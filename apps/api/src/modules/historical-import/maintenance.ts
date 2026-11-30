/**
 * Verification, measured reports, batch rollback and demo-data cleanup for historical imports.
 * Every destructive operation previews first, requires an explicit confirmation flag, writes a
 * backup, and touches only rows it can prove it owns (import batch / seed fixture keys).
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { DEMO_FIXTURE_KEYS, type PrismaClient } from "@find/db";
import type { StorageDriver } from "../media/storage.js";
import type { Manifest } from "./runner.js";

const PERMANENT_LOT_SKIPS = ["LOT_NUMBER_UNSUPPORTED", "LOT_ID_MISSING", "LOT_NUMBER_DUPLICATE", "LOT_INVALID"];

const jsonText = (v: unknown) => `${JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2)}\n`;

async function writeOut(dir: string, name: string, value: unknown): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, name);
  await writeFile(file, jsonText(value), "utf8");
  return file;
}

export async function readManifest(dir: string): Promise<Manifest | null> {
  try {
    return JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8")) as Manifest;
  } catch {
    return null;
  }
}

/* -------------------------------- verify ------------------------------- */

export interface AuctionVerification {
  auction: string;
  status: "COMPLETE" | "MISSING" | "INCOMPLETE";
  lotsExpected: number;
  lotsImported: number;
  lotsSkippedBySource: number;
  resultsImported: number;
  imagesExpected: number;
  imagesImported: number;
}

export async function verifyAgainstManifest(prisma: PrismaClient, manifest: Manifest, provider: string, houseCodes: string[] | null) {
  const houses = [];
  for (const h of manifest.houses.filter((x) => !houseCodes || houseCodes.includes(x.code))) {
    const auctions: AuctionVerification[] = [];
    for (const a of h.auctions.filter((x) => x.discoveryStatus === "DISCOVERED")) {
      const ref = `${h.code}/${a.sourceAuctionId}`;
      const row = await prisma.auction.findUnique({ where: { sourceProvider_sourceHouseId_sourceAuctionId: { sourceProvider: provider, sourceHouseId: h.code, sourceAuctionId: a.sourceAuctionId } }, select: { id: true } });
      const skipped = await prisma.historicalImportIssue.findMany({ where: { sourceRef: { startsWith: `${ref}/` }, code: { in: PERMANENT_LOT_SKIPS } }, distinct: ["sourceRef"], select: { sourceRef: true } });
      const lotsExpected = (a.lotsInDocument ?? 0) - skipped.length;
      if (!row) {
        auctions.push({ auction: ref, status: "MISSING", lotsExpected, lotsImported: 0, lotsSkippedBySource: skipped.length, resultsImported: 0, imagesExpected: a.imageCount ?? 0, imagesImported: 0 });
        continue;
      }
      const lots = await prisma.lot.findMany({ where: { auctionId: row.id, isExternalHistorical: true }, select: { resultStatus: true, sourceContent: true, _count: { select: { images: true } } } });
      const imagesExpected = lots.reduce((n, l) => n + new Set(((l.sourceContent as { images?: string[] } | null)?.images ?? [])).size, 0);
      const imagesImported = lots.reduce((n, l) => n + l._count.images, 0);
      const resultsImported = lots.filter((l) => l.resultStatus && l.resultStatus !== "RESULT_UNKNOWN").length;
      const complete = lots.length >= lotsExpected && imagesImported >= imagesExpected;
      auctions.push({ auction: ref, status: complete ? "COMPLETE" : "INCOMPLETE", lotsExpected, lotsImported: lots.length, lotsSkippedBySource: skipped.length, resultsImported, imagesExpected, imagesImported });
    }
    const sum = (k: keyof AuctionVerification) => auctions.reduce((n, a) => n + (a[k] as number), 0);
    houses.push({
      house: h.code,
      auctionsDiscovered: auctions.length,
      auctionsComplete: auctions.filter((a) => a.status === "COMPLETE").length,
      auctionsMissing: auctions.filter((a) => a.status === "MISSING").map((a) => a.auction),
      auctionsIncomplete: auctions.filter((a) => a.status === "INCOMPLETE"),
      lotsExpected: sum("lotsExpected"),
      lotsImported: sum("lotsImported"),
      lotsSkippedBySource: sum("lotsSkippedBySource"),
      resultsImported: sum("resultsImported"),
      imagesExpected: sum("imagesExpected"),
      imagesImported: sum("imagesImported"),
      complete: auctions.length > 0 && auctions.every((a) => a.status === "COMPLETE"),
    });
  }
  return { schema: "find-historical-verify/1", manifestGeneratedAt: manifest.generatedAt, houses };
}

/* -------------------------------- report ------------------------------- */

export async function buildReport(prisma: PrismaClient, manifest: Manifest | null) {
  const houses = await prisma.auctionHouse.findMany({
    where: { isExternalHistorical: true },
    select: { id: true, slug: true, name: true, sourceHouseId: true, rightsStatus: true, publicationStatus: true },
    orderBy: { slug: "asc" },
  });
  const perHouse = [];
  for (const h of houses) {
    const [range, auctions, lots, byResult, lotImages, assets, openImageIssues, openFailures] = await Promise.all([
      prisma.auction.aggregate({ where: { houseId: h.id, isExternalHistorical: true }, _min: { startsAt: true }, _max: { startsAt: true } }),
      prisma.auction.count({ where: { houseId: h.id, isExternalHistorical: true } }),
      prisma.lot.count({ where: { houseId: h.id, isExternalHistorical: true } }),
      prisma.lot.groupBy({ by: ["resultStatus"], where: { houseId: h.id, isExternalHistorical: true }, _count: { _all: true } }),
      prisma.lotImage.count({ where: { houseId: h.id, lot: { isExternalHistorical: true } } }),
      prisma.mediaAsset.aggregate({ where: { houseId: h.id, sourceUrl: { not: null }, status: "READY" }, _count: { _all: true }, _sum: { byteSize: true } }),
      prisma.historicalImportIssue.count({ where: { kind: "IMAGE", resolvedAt: null, sourceRef: { startsWith: `${h.sourceHouseId}/` } } }),
      prisma.historicalImportIssue.count({ where: { kind: { in: ["AUCTION", "LOT"] }, resolvedAt: null, code: { notIn: ["AUCTION_NOT_COMPLETED", "LOT_WITHOUT_IMAGES", "SOLD_PRICE_NOT_PUBLISHED"] }, sourceRef: { startsWith: `${h.sourceHouseId}/` } } }),
    ]);
    const m = manifest?.houses.find((x) => x.code === h.sourceHouseId);
    const discovered = m?.auctions.filter((a) => a.discoveryStatus === "DISCOVERED") ?? [];
    const result = (s: string) => byResult.find((r) => r.resultStatus === s)?._count._all ?? 0;
    perHouse.push({
      house: h.sourceHouseId,
      slug: h.slug,
      name: h.name,
      rightsStatus: h.rightsStatus,
      publicationStatus: h.publicationStatus,
      earliestAuction: range._min.startsAt?.toISOString() ?? null,
      latestAuction: range._max.startsAt?.toISOString() ?? null,
      auctionsDiscovered: m ? discovered.length : null,
      auctionsImported: auctions,
      lotsDiscovered: m ? discovered.reduce((n, a) => n + (a.lotsInDocument ?? 0), 0) : null,
      lotsImported: lots,
      sold: result("SOLD"),
      unsold: result("UNSOLD"),
      withdrawn: result("WITHDRAWN"),
      cancelled: result("CANCELLED"),
      unknown: result("RESULT_UNKNOWN"),
      imagesDiscovered: m ? discovered.reduce((n, a) => n + (a.imageCount ?? 0), 0) : null,
      imagesAttached: lotImages,
      imageAssetsStored: assets._count._all,
      originalBytesStored: assets._sum.byteSize ?? 0,
      imagesFailedOpen: openImageIssues,
      importFailuresOpen: openFailures,
    });
  }
  const jobs = await prisma.historicalImportJob.aggregate({ where: { dryRun: false }, _sum: { duplicatesPrevented: true, bytesStored: true, imagesFailed: true } });
  return {
    schema: "find-historical-report/1",
    generatedAt: new Date().toISOString(),
    houses: perHouse,
    global: {
      housesImported: perHouse.length,
      auctionsImported: perHouse.reduce((n, h) => n + h.auctionsImported, 0),
      lotsImported: perHouse.reduce((n, h) => n + h.lotsImported, 0),
      resultsImported: perHouse.reduce((n, h) => n + h.sold + h.unsold + h.withdrawn + h.cancelled, 0),
      imagesAttached: perHouse.reduce((n, h) => n + h.imagesAttached, 0),
      bytesStoredAllRuns: jobs._sum.bytesStored ?? 0n,
      duplicatesPrevented: jobs._sum.duplicatesPrevented ?? 0,
    },
  };
}

/* ------------------------------- rollback ------------------------------ */

/**
 * Removes the historical rows last written by `batchId` (rows later re-written by another
 * batch carry that batch's id and are kept). Lot images cascade; media objects are deleted
 * from storage only when no remaining lot references them.
 */
export async function rollbackBatch(prisma: PrismaClient, storage: StorageDriver | null, batchId: string, confirm: boolean, outDir: string) {
  const where = { importBatchId: batchId, isExternalHistorical: true };
  const preview = {
    lots: await prisma.lot.count({ where }),
    auctions: await prisma.auction.count({ where }),
    mediaAssets: await prisma.mediaAsset.count({ where: { importBatchId: batchId } }),
    houses: await prisma.auctionHouse.count({ where }),
  };
  if (!confirm) return { executed: false, preview };

  const backup = {
    batchId,
    houses: await prisma.auctionHouse.findMany({ where }),
    auctions: await prisma.auction.findMany({ where }),
    lots: await prisma.lot.findMany({ where }),
    mediaAssets: await prisma.mediaAsset.findMany({ where: { importBatchId: batchId } }),
  };
  const backupFile = await writeOut(path.join(outDir, "backups"), `rollback-${batchId}-${Date.now()}.json`, backup);

  const deleted = { lots: 0, auctions: 0, mediaAssets: 0, houses: 0 };
  for (;;) {
    const ids = (await prisma.lot.findMany({ where, select: { id: true }, take: 500 })).map((l) => l.id);
    if (!ids.length) break;
    deleted.lots += (await prisma.lot.deleteMany({ where: { id: { in: ids } } })).count;
  }
  deleted.auctions = (await prisma.auction.deleteMany({ where: { ...where, lots: { none: {} } } })).count;
  const assets = await prisma.mediaAsset.findMany({ where: { importBatchId: batchId, lotImages: { none: {} }, coverAuctions: { none: {} } }, select: { id: true, originalKey: true, displayKey: true, thumbKey: true } });
  for (const a of assets) {
    if (storage && !a.originalKey.endsWith("/pending")) {
      await storage.remove(a.originalKey, "private").catch(() => undefined);
      if (a.displayKey) await storage.remove(a.displayKey, "public").catch(() => undefined);
      if (a.thumbKey) await storage.remove(a.thumbKey, "public").catch(() => undefined);
    }
    await prisma.mediaAsset.delete({ where: { id: a.id } });
    deleted.mediaAssets++;
  }
  deleted.houses = (await prisma.auctionHouse.deleteMany({ where: { ...where, auctions: { none: {} }, memberships: { none: {} }, media: { none: {} } } })).count;
  return { executed: true, preview, deleted, backupFile };
}

/* ----------------------------- demo cleanup ---------------------------- */

/** Rows that came from the fictional seed (identified by its fixture keys, never by name). */
export async function demoCleanupPreview(prisma: PrismaClient) {
  const houses = await prisma.auctionHouse.findMany({ where: { slug: { in: [...DEMO_FIXTURE_KEYS.houseSlugs] }, isExternalHistorical: false }, select: { id: true, slug: true } });
  const houseIds = houses.map((h) => h.id);
  const fixtureAuction = new Set(DEMO_FIXTURE_KEYS.auctions.map((a) => `${a.house}/${a.slug}`));
  const auctions = await prisma.auction.findMany({ where: { houseId: { in: houseIds } }, select: { id: true, slug: true, house: { select: { slug: true } } } });
  const userCreatedAuctions = auctions.filter((a) => !fixtureAuction.has(`${a.house.slug}/${a.slug}`)).map((a) => `${a.house.slug}/${a.slug}`);
  const counts = {
    houses: houses.length,
    auctions: auctions.length,
    lots: await prisma.lot.count({ where: { houseId: { in: houseIds } } }),
    lotImages: await prisma.lotImage.count({ where: { houseId: { in: houseIds } } }),
    mediaAssets: await prisma.mediaAsset.count({ where: { houseId: { in: houseIds } } }),
    memberships: await prisma.houseMembership.count({ where: { houseId: { in: houseIds } } }),
    invitations: await prisma.houseInvitation.count({ where: { houseId: { in: houseIds } } }),
    bidderRegistrations: await prisma.bidderRegistration.count({ where: { houseId: { in: houseIds } } }),
    catalogImports: await prisma.catalogImport.count({ where: { houseId: { in: houseIds } } }),
  };
  const replacement = await prisma.auctionHouse.count({ where: { isExternalHistorical: true, rightsStatus: "AUTHORIZED", publicationStatus: "PUBLISHED", auctions: { some: { publicationStatus: "PUBLISHED", lots: { some: { publicationStatus: "PUBLISHED" } } } } } });
  return {
    houses: houses.map((h) => h.slug),
    counts,
    userCreatedAuctions,
    preserved: "users, accounts, sessions, platform admins, categories, settings, imported historical data, test fixtures (t- prefix)",
    replacementPublicHouses: replacement,
  };
}

export async function demoCleanup(prisma: PrismaClient, storage: StorageDriver | null, opts: { confirm: boolean; nodeEnv: string; outDir: string; includeUserContent: boolean }) {
  const preview = await demoCleanupPreview(prisma);
  const blockers: string[] = [];
  if (opts.nodeEnv === "production") blockers.push("Refusing to run demo cleanup in production without a separate, explicit approval process");
  if (preview.replacementPublicHouses === 0) blockers.push("No authorized, published real auction data exists yet — the demo data is the only usable dataset and is kept");
  if (preview.userCreatedAuctions.length && !opts.includeUserContent) blockers.push(`Demo houses contain records not created by the seed (${preview.userCreatedAuctions.join(", ")}); review them and pass --include-user-content to remove them too`);
  if (!opts.confirm || blockers.length) return { executed: false, preview, blockers };

  const houseIds = (await prisma.auctionHouse.findMany({ where: { slug: { in: preview.houses }, isExternalHistorical: false }, select: { id: true } })).map((h) => h.id);
  const backup = {
    houses: await prisma.auctionHouse.findMany({ where: { id: { in: houseIds } } }),
    auctions: await prisma.auction.findMany({ where: { houseId: { in: houseIds } } }),
    lots: await prisma.lot.findMany({ where: { houseId: { in: houseIds } } }),
    lotImages: await prisma.lotImage.findMany({ where: { houseId: { in: houseIds } } }),
    mediaAssets: await prisma.mediaAsset.findMany({ where: { houseId: { in: houseIds } } }),
    memberships: await prisma.houseMembership.findMany({ where: { houseId: { in: houseIds } } }),
    invitations: await prisma.houseInvitation.findMany({ where: { houseId: { in: houseIds } } }),
  };
  const backupFile = await writeOut(path.join(opts.outDir, "backups"), `demo-cleanup-${Date.now()}.json`, backup);
  await prisma.$transaction(async (tx) => {
    await tx.bidderRegistrationEvent.deleteMany({ where: { houseId: { in: houseIds } } });
    await tx.bidderRegistration.deleteMany({ where: { houseId: { in: houseIds } } });
    await tx.catalogImport.deleteMany({ where: { houseId: { in: houseIds } } });
    await tx.auctionPublicationEvent.deleteMany({ where: { houseId: { in: houseIds } } });
    await tx.lot.deleteMany({ where: { houseId: { in: houseIds } } });
    await tx.auction.deleteMany({ where: { houseId: { in: houseIds } } });
    await tx.mediaAsset.deleteMany({ where: { houseId: { in: houseIds } } });
    await tx.houseInvitation.deleteMany({ where: { houseId: { in: houseIds } } });
    await tx.houseMembership.deleteMany({ where: { houseId: { in: houseIds } } });
    await tx.auctionHouse.deleteMany({ where: { id: { in: houseIds } } });
  });
  for (const a of backup.mediaAssets) {
    if (!storage) break;
    await storage.remove(a.originalKey, "private").catch(() => undefined);
    if (a.displayKey) await storage.remove(a.displayKey, "public").catch(() => undefined);
    if (a.thumbKey) await storage.remove(a.thumbKey, "public").catch(() => undefined);
  }
  return { executed: true, preview, blockers, backupFile };
}
