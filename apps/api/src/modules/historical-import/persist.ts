/**
 * Database persistence for normalized historical records, using the EXISTING entities
 * (auction_house → auction → lot → lot_image/media_asset) plus provenance columns.
 *
 * Idempotency: rows are addressed by their source identity (provider + house + auction + lot
 * ids, unique in the database). A record whose source hash is unchanged is not rewritten.
 * Batching: the auction header commits first, then lots in independent transactions of
 * `lotBatchSize`; a failure affects only its batch, and re-running converges.
 */
import { Prisma, type PrismaClient } from "@find/db";
import type { RightsStatus } from "./types.js";
import { dataHash } from "./normalize.js";
import type { ImportIssue, NormalizedAuction, NormalizedCatalog, NormalizedHouse, NormalizedLot } from "./types.js";

export interface PersistContext {
  prisma: PrismaClient;
  provider: string;
  batchId: string;
  now: Date;
  /** Records become publicly visible (PUBLISHED) only with publication authorization. */
  publish: boolean;
  rightsStatus: RightsStatus;
  rightsReference: string | null;
  lotBatchSize: number;
}

export class PersistError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
const json = (v: unknown) => v as Prisma.InputJsonValue;

/* -------------------------------- house -------------------------------- */

export async function upsertHouse(ctx: PersistContext, h: NormalizedHouse): Promise<{ id: string; created: boolean; changed: boolean }> {
  const { prisma } = ctx;
  const existing = await prisma.auctionHouse.findUnique({
    where: { sourceProvider_sourceHouseId: { sourceProvider: ctx.provider, sourceHouseId: h.sourceHouseId } },
    select: { id: true, sourceDataHash: true, rightsStatus: true, rightsReference: true, publicationStatus: true },
  });
  const publicationStatus = ctx.publish ? ("PUBLISHED" as const) : ("DRAFT" as const);
  if (!existing) {
    const clash = await prisma.auctionHouse.findUnique({ where: { slug: h.slug }, select: { isExternalHistorical: true } });
    if (clash) throw new PersistError("HOUSE_SLUG_CONFLICT", `A house with slug "${h.slug}" already exists and is not this source house; nothing was overwritten`);
    const row = await prisma.auctionHouse.create({
      data: {
        slug: h.slug,
        name: h.name,
        countryCode: h.countryCode,
        timezone: h.timezone,
        websiteUrl: h.websiteUrl,
        defaultCurrency: h.defaultCurrency,
        publicationStatus,
        isExternalHistorical: true,
        sourceProvider: ctx.provider,
        sourceHouseId: h.sourceHouseId,
        sourceUrl: h.sourceUrl,
        rightsStatus: ctx.rightsStatus,
        rightsReference: ctx.rightsReference,
        sourceContent: json(h.sourceContent),
        sourceDataHash: h.hash,
        importBatchId: ctx.batchId,
        importedAt: ctx.now,
        lastSyncedAt: ctx.now,
      },
      select: { id: true },
    });
    return { id: row.id, created: true, changed: true };
  }
  const changed = existing.sourceDataHash !== h.hash || existing.rightsStatus !== ctx.rightsStatus || existing.rightsReference !== ctx.rightsReference || existing.publicationStatus !== publicationStatus;
  await prisma.auctionHouse.update({
    where: { id: existing.id },
    data: changed
      ? {
          name: h.name,
          countryCode: h.countryCode,
          timezone: h.timezone,
          websiteUrl: h.websiteUrl,
          defaultCurrency: h.defaultCurrency,
          publicationStatus,
          rightsStatus: ctx.rightsStatus,
          rightsReference: ctx.rightsReference,
          sourceUrl: h.sourceUrl,
          sourceContent: json(h.sourceContent),
          sourceDataHash: h.hash,
          importBatchId: ctx.batchId,
          lastSyncedAt: ctx.now,
        }
      : { lastSyncedAt: ctx.now },
  });
  return { id: existing.id, created: false, changed };
}

/* ------------------------------- auction ------------------------------- */

async function upsertAuction(ctx: PersistContext, houseId: string, houseCode: string, a: NormalizedAuction, etag: string | null, issues: ImportIssue[]): Promise<{ id: string; created: boolean; changed: boolean }> {
  const { prisma } = ctx;
  const ref = `${houseCode}/${a.sourceAuctionId}`;
  return prisma.$transaction(async (tx) => {
    const existing = await tx.auction.findUnique({
      where: { sourceProvider_sourceHouseId_sourceAuctionId: { sourceProvider: ctx.provider, sourceHouseId: houseCode, sourceAuctionId: a.sourceAuctionId } },
      select: { id: true, sourceDataHash: true, publicationStatus: true, houseId: true },
    });
    if (existing && existing.houseId !== houseId) throw new PersistError("AUCTION_HOUSE_MISMATCH", `${ref} belongs to another house`);

    let auctionNumber = a.auctionNumber;
    if (auctionNumber) {
      const other = await tx.auction.findFirst({ where: { houseId, auctionNumber, NOT: existing ? { id: existing.id } : undefined }, select: { id: true } });
      if (other) {
        issues.push({ kind: "AUCTION", sourceRef: ref, code: "AUCTION_NUMBER_CONFLICT", message: `Auction number ${auctionNumber} is already used in this house; kept in source metadata only` });
        auctionNumber = null;
      }
    }
    const publicationStatus = ctx.publish ? ("PUBLISHED" as const) : ("DRAFT" as const);
    const data = {
      auctionNumber,
      title: a.title,
      description: a.description,
      format: a.format,
      runState: "CLOSED" as const,
      publicationStatus,
      publishedAt: ctx.publish ? ctx.now : null,
      startsAt: a.startsAt,
      endsAt: a.endsAt,
      timezone: a.timezone,
      currency: a.currency,
      location: a.location,
      buyerPremiumBps: a.buyerPremiumBps,
      collectionInfo: a.collectionInfo,
      registrationRequired: false,
      sourceUrl: a.sourceUrl,
      sourceContent: json({ ...a.sourceContent, etag }),
      sourceDataHash: a.hash,
      importBatchId: ctx.batchId,
      lastSyncedAt: ctx.now,
    };
    if (!existing) {
      const row = await tx.auction.create({
        data: { ...data, houseId, slug: a.slug, isExternalHistorical: true, sourceProvider: ctx.provider, sourceHouseId: houseCode, sourceAuctionId: a.sourceAuctionId, importedAt: ctx.now },
        select: { id: true },
      });
      return { id: row.id, created: true, changed: true };
    }
    const changed = existing.sourceDataHash !== a.hash || existing.publicationStatus !== publicationStatus;
    if (changed) {
      const { publishedAt, ...rest } = data;
      await tx.auction.update({ where: { id: existing.id }, data: { ...rest, ...(existing.publicationStatus !== publicationStatus ? { publishedAt } : {}) } });
    } else {
      await tx.auction.update({ where: { id: existing.id }, data: { lastSyncedAt: ctx.now, sourceContent: json({ ...a.sourceContent, etag }) } });
    }
    // Free the catalogue order (unique per auction) so lots can take their source positions.
    await tx.$executeRaw`
      UPDATE lot SET sort_order = 1000000 + ranked.rn
      FROM (SELECT id, row_number() OVER (ORDER BY sort_order) AS rn FROM lot WHERE auction_id = ${existing.id}::uuid) AS ranked
      WHERE lot.id = ranked.id`;
    return { id: existing.id, created: false, changed };
  });
}

/* --------------------------------- lots -------------------------------- */

export interface LotRef {
  id: string;
  sourceLotId: string;
  images: NormalizedLot["images"];
  imagesInSync: boolean;
}

export interface CatalogPersistResult {
  auctionId: string;
  auctionCreated: boolean;
  auctionChanged: boolean;
  lotsCreated: number;
  lotsUpdated: number;
  lotsUnchanged: number;
  resultsStored: number;
  lots: LotRef[];
  issues: ImportIssue[];
}

export const imageUrlsHash = (images: NormalizedLot["images"]) => dataHash(images.map((i) => i.url));

export async function persistCatalog(
  ctx: PersistContext,
  house: { id: string; code: string },
  catalog: NormalizedCatalog,
  etag: string | null,
  categoryFor: (lot: NormalizedLot) => string | null,
  shouldStop: () => boolean = () => false,
): Promise<CatalogPersistResult> {
  const issues: ImportIssue[] = [];
  const auction = await upsertAuction(ctx, house.id, house.code, catalog.auction, etag, issues);
  const result: CatalogPersistResult = { auctionId: auction.id, auctionCreated: auction.created, auctionChanged: auction.changed, lotsCreated: 0, lotsUpdated: 0, lotsUnchanged: 0, resultsStored: 0, lots: [], issues };
  const publicationStatus = ctx.publish ? ("PUBLISHED" as const) : ("DRAFT" as const);

  for (let i = 0; i < catalog.lots.length; i += ctx.lotBatchSize) {
    if (shouldStop()) throw new PersistError("INTERRUPTED", "Stopped by signal between lot batches");
    const chunk = catalog.lots.slice(i, i + ctx.lotBatchSize);
    const chunkRefs: LotRef[] = [];
    const counts = { created: 0, updated: 0, unchanged: 0, results: 0 };
    const chunkIssues: ImportIssue[] = [];
    await ctx.prisma.$transaction(
      async (tx) => {
        const existingRows = await tx.lot.findMany({
          where: { sourceProvider: ctx.provider, sourceHouseId: house.code, sourceAuctionId: catalog.auction.sourceAuctionId, sourceLotId: { in: chunk.map((l) => l.sourceLotId) } },
          select: { id: true, sourceLotId: true, sourceDataHash: true, categoryId: true, sortOrder: true, publicationStatus: true, sourceContent: true },
        });
        const bySource = new Map(existingRows.map((r) => [r.sourceLotId!, r]));
        for (const lot of chunk) {
          const ref = `${house.code}/${catalog.auction.sourceAuctionId}/${lot.sourceLotId}`;
          const categoryId = categoryFor(lot);
          const prev = bySource.get(lot.sourceLotId);
          const sync = (prev?.sourceContent as { imageSync?: { urlsHash?: string; complete?: boolean } } | null)?.imageSync;
          const imagesInSync = !!sync?.complete && sync.urlsHash === imageUrlsHash(lot.images);
          if (prev && prev.sourceDataHash === lot.hash && prev.categoryId === categoryId && prev.publicationStatus === publicationStatus) {
            await tx.lot.update({ where: { id: prev.id }, data: { sortOrder: lot.sortOrder, lastSyncedAt: ctx.now } });
            counts.unchanged++;
            if (lot.result.status !== "RESULT_UNKNOWN") counts.results++;
            chunkRefs.push({ id: prev.id, sourceLotId: lot.sourceLotId, images: lot.images, imagesInSync });
            continue;
          }
          const data = {
            lotNumber: lot.lotNumber,
            sortOrder: lot.sortOrder,
            title: lot.title,
            subtitle: lot.subtitle,
            description: lot.description,
            conditionReport: lot.conditionReport,
            tags: lot.tags,
            categoryId,
            startingPriceMinor: lot.startingPriceMinor,
            estimateLowMinor: lot.estimateLowMinor,
            estimateHighMinor: lot.estimateHighMinor,
            externalRef: (lot.sourceContent.internalCatalogNumber as string | null)?.slice(0, 100) ?? null,
            status: lot.result.lotStatus,
            resultStatus: lot.result.status,
            soldPriceMinor: lot.result.soldPriceMinor,
            soldPriceBasis: lot.result.soldPriceBasis,
            soldAt: lot.result.soldAt,
            bidCount: lot.result.bidCount,
            publicationStatus,
            publishedAt: ctx.publish ? ctx.now : null,
            sourceUrl: lot.sourceUrl,
            // Keep the image-sync marker across text updates; it is reset when the URL list changes.
            sourceContent: json({ ...lot.sourceContent, images: lot.images.map((im) => im.url), imageSync: imagesInSync ? sync : undefined }),
            sourceDataHash: lot.hash,
            importBatchId: ctx.batchId,
            lastSyncedAt: ctx.now,
          };
          try {
            await tx.$executeRaw`SAVEPOINT lot_upsert`;
            if (prev) {
              await tx.lot.update({ where: { id: prev.id }, data });
              counts.updated++;
              chunkRefs.push({ id: prev.id, sourceLotId: lot.sourceLotId, images: lot.images, imagesInSync });
            } else {
              const row = await tx.lot.create({
                data: { ...data, houseId: house.id, auctionId: auction.id, isExternalHistorical: true, sourceProvider: ctx.provider, sourceHouseId: house.code, sourceAuctionId: catalog.auction.sourceAuctionId, sourceLotId: lot.sourceLotId, importedAt: ctx.now },
                select: { id: true },
              });
              counts.created++;
              chunkRefs.push({ id: row.id, sourceLotId: lot.sourceLotId, images: lot.images, imagesInSync: false });
            }
            await tx.$executeRaw`RELEASE SAVEPOINT lot_upsert`;
            if (lot.result.status !== "RESULT_UNKNOWN") counts.results++;
          } catch (error) {
            await tx.$executeRaw`ROLLBACK TO SAVEPOINT lot_upsert`;
            if (!isUniqueViolation(error)) throw error;
            chunkIssues.push({ kind: "LOT", sourceRef: ref, code: "LOT_NUMBER_CONFLICT", message: `Lot number ${lot.lotNumber} is already taken by another lot of this auction` });
          }
        }
      },
      { timeout: 120_000, maxWait: 30_000 },
    );
    // Counters are applied only after the batch committed.
    result.lotsCreated += counts.created;
    result.lotsUpdated += counts.updated;
    result.lotsUnchanged += counts.unchanged;
    result.resultsStored += counts.results;
    result.lots.push(...chunkRefs);
    issues.push(...chunkIssues);
  }
  return result;
}

/** Marks a lot's images as fully synchronized with the given source URL list. */
export async function markImagesSynced(prisma: PrismaClient, lotId: string, images: NormalizedLot["images"]): Promise<void> {
  await prisma.$executeRaw`
    UPDATE lot SET source_content = jsonb_set(COALESCE(source_content, '{}'::jsonb), '{imageSync}', ${JSON.stringify({ urlsHash: imageUrlsHash(images), complete: true })}::jsonb)
    WHERE id = ${lotId}::uuid`;
}
