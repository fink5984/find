import { Injectable } from "@nestjs/common";
import type {
  AuctionDetailDto,
  AuctionPublicationStatus,
  LotDetailDto,
  ManageAuctionDto,
  ManageAuctionSummaryDto,
  PageDto,
  PublicationCheckDto,
  PublicationEventDto,
  PublicationIssueDto,
} from "@find/contracts";
import { type Prisma } from "@find/db";
import { conflict, invalid, notFound } from "../../common/errors.js";
import { skipTake, toPage } from "../../common/pagination.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { auctionDetailSelect, CatalogMapper, lotDetailSelect } from "../catalog/catalog.mapper.js";
import type { Actor, HouseContext } from "../identity/guards.js";
import { SettingsService } from "../settings/settings.service.js";
import type { AuctionDuplicateDto, AuctionInputDto, AuctionPatchDto, IncrementRuleInput } from "./dto.js";
import { manageAuctionSelect, manageAuctionSummarySelect, ManageMapper } from "./manage.mapper.js";

/** Allowed publication transitions. Anything else is a 409. */
const TRANSITIONS: Record<AuctionPublicationStatus, readonly AuctionPublicationStatus[]> = {
  DRAFT: ["SCHEDULED", "PUBLISHED"],
  SCHEDULED: ["DRAFT", "PUBLISHED", "CANCELLED"],
  PUBLISHED: ["DRAFT", "CANCELLED", "ARCHIVED"],
  CANCELLED: ["ARCHIVED"],
  ARCHIVED: [],
};

const FEE_FIELDS = ["buyerPremiumBps", "taxRateBps", "taxBase"] as const;

export function slugify(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
}

function date(value: string | null | undefined): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw invalid("date", "INVALID_DATE");
  return d;
}

function validateRules(rules: IncrementRuleInput[] | undefined): Prisma.InputJsonValue | undefined {
  if (rules === undefined) return undefined;
  if (rules.length === 0) return [];
  if (rules[0]!.fromMinor !== "0") throw invalid("biddingRules", "FIRST_BAND_MUST_START_AT_ZERO");
  for (const [i, r] of rules.entries()) {
    if (BigInt(r.incrementMinor) <= 0n) throw invalid(`biddingRules.${i}.incrementMinor`, "MUST_BE_POSITIVE");
    if (i > 0 && BigInt(r.fromMinor) <= BigInt(rules[i - 1]!.fromMinor)) throw invalid(`biddingRules.${i}.fromMinor`, "MUST_INCREASE");
  }
  return rules.map((r) => ({ fromMinor: r.fromMinor, incrementMinor: r.incrementMinor }));
}

@Injectable()
export class ManageAuctionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mapper: ManageMapper,
    private readonly publicMapper: CatalogMapper,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  /**
   * Phase 04.5 platform restrictions applied to every auction write: the currency must be one the
   * platform supports and the buyer's premium may not exceed the platform maximum. Values that are
   * not being changed are never re-validated (no retroactive change of an existing auction's terms).
   */
  private async assertPlatformPolicy(currency: string | undefined, buyerPremiumBps: number | undefined): Promise<void> {
    if (currency !== undefined) {
      const supported = await this.settings.platform<string[]>("platform.supportedCurrencies");
      if (!supported.includes(currency)) throw invalid("currency", "NOT_IN_SUPPORTED_LIST");
    }
    if (buyerPremiumBps !== undefined) {
      const max = await this.settings.platform<number>("auction.maxBuyerPremiumBps");
      if (buyerPremiumBps > max) throw invalid("buyerPremiumBps", "EXCEEDS_PLATFORM_MAXIMUM");
    }
  }

  /** Platform-controlled house limit: maximum auctions that are not closed, cancelled or archived. */
  private async assertActiveAuctionLimit(house: HouseContext): Promise<void> {
    const limit = await this.settings.house<number | null>(house.id, "limits.maxActiveAuctions");
    if (limit === null) return;
    const active = await this.prisma.client.auction.count({ where: { houseId: house.id, isSandbox: false, isExternalHistorical: false, publicationStatus: { in: ["DRAFT", "SCHEDULED", "PUBLISHED"] }, runState: { notIn: ["CLOSED", "CANCELLED"] } } });
    if (active >= limit) throw conflict("HOUSE_LIMIT_ACTIVE_AUCTIONS");
  }

  /**
   * Values a new auction takes when the request omits them: house defaults (which themselves
   * inherit platform defaults) and the house profile. Explicit request values always win.
   */
  async newAuctionDefaults(house: HouseContext) {
    const [eff, profile] = await Promise.all([
      this.settings.houseEffective(house.id),
      this.prisma.client.auctionHouse.findUniqueOrThrow({ where: { id: house.id }, select: { defaultCurrency: true, timezone: true, addressLine: true, city: true, contactEmail: true, contactPhone: true } }),
    ]);
    const v = <T>(k: string) => eff.get(k)!.value as T;
    const contact = [profile.contactEmail, profile.contactPhone].filter(Boolean).join(" · ") || null;
    const location = [profile.addressLine, profile.city].filter(Boolean).join(", ") || null;
    return {
      format: v<"LIVE" | "TIMED">("auction.defaultFormat"),
      currency: profile.defaultCurrency,
      timezone: profile.timezone,
      buyerPremiumBps: v<number>("auction.buyerPremiumBps"),
      taxRateBps: v<number>("auction.taxRateBps"),
      taxBase: v<"NONE" | "PREMIUM" | "HAMMER_AND_PREMIUM">("auction.taxBase"),
      terms: v<string | null>("auction.terms"),
      shippingInfo: v<string | null>("auction.shippingInfo"),
      collectionInfo: v<string | null>("auction.collectionInfo"),
      registrationNotes: v<string | null>("auction.registrationNotes"),
      registrationRequired: v<boolean>("bidders.approvalRequired"),
      contactInfo: contact ? contact.slice(0, 1000) : null,
      location: location ? location.slice(0, 200) : null,
    };
  }

  private async publishedCounts(auctionIds: string[]): Promise<Map<string, number>> {
    if (!auctionIds.length) return new Map();
    const rows = await this.prisma.client.lot.groupBy({ by: ["auctionId"], where: { auctionId: { in: auctionIds }, publicationStatus: "PUBLISHED" }, _count: { _all: true } });
    return new Map(rows.map((r) => [r.auctionId, r._count._all]));
  }

  async list(house: HouseContext, q: { status?: AuctionPublicationStatus; page: number; pageSize: number }): Promise<PageDto<ManageAuctionSummaryDto>> {
    const where: Prisma.AuctionWhereInput = { houseId: house.id, ...(q.status ? { publicationStatus: q.status } : {}) };
    const [total, rows] = await this.prisma.client.$transaction([
      this.prisma.client.auction.count({ where }),
      this.prisma.client.auction.findMany({ where, orderBy: [{ startsAt: "desc" }, { id: "asc" }], ...skipTake(q.page, q.pageSize), select: manageAuctionSummarySelect }),
    ]);
    const counts = await this.publishedCounts(rows.map((r) => r.id));
    return toPage(
      rows.map((r) => this.mapper.auctionSummary(r, counts.get(r.id) ?? 0)),
      total,
      q.page,
      q.pageSize,
    );
  }

  /** Loads an auction strictly within the actor's house. */
  async find(house: HouseContext, slug: string) {
    const row = await this.prisma.client.auction.findFirst({ where: { houseId: house.id, slug }, select: manageAuctionSelect });
    if (!row) throw notFound("Auction");
    return row;
  }

  async get(house: HouseContext, slug: string): Promise<ManageAuctionDto> {
    const row = await this.find(house, slug);
    const counts = await this.publishedCounts([row.id]);
    return this.mapper.auction(row, counts.get(row.id) ?? 0);
  }

  private async assertCover(house: HouseContext, coverAssetId: string | null | undefined): Promise<void> {
    if (!coverAssetId) return;
    const asset = await this.prisma.client.mediaAsset.findFirst({ where: { id: coverAssetId, houseId: house.id, status: "READY" }, select: { id: true } });
    if (!asset) throw invalid("coverAssetId", "ASSET_NOT_READY");
  }

  private checkDates(format: string, startsAt: Date, endsAt: Date | null, previewStartsAt: Date | null, previewEndsAt: Date | null): void {
    if (format === "TIMED" && !endsAt) throw invalid("endsAt", "REQUIRED_FOR_TIMED");
    if (endsAt && endsAt <= startsAt) throw invalid("endsAt", "MUST_BE_AFTER_START");
    if (previewStartsAt && previewEndsAt && previewEndsAt <= previewStartsAt) throw invalid("previewEndsAt", "MUST_BE_AFTER_PREVIEW_START");
  }

  async create(house: HouseContext, actor: Actor, input: AuctionInputDto, requestId: string | null): Promise<ManageAuctionDto> {
    const d = await this.newAuctionDefaults(house);
    const format = input.format ?? d.format;
    const currency = input.currency ?? d.currency;
    const buyerPremiumBps = input.buyerPremiumBps ?? d.buyerPremiumBps;
    const startsAt = date(input.startsAt)!;
    const endsAt = date(input.endsAt) ?? null;
    const previewStartsAt = date(input.previewStartsAt) ?? null;
    const previewEndsAt = date(input.previewEndsAt) ?? null;
    this.checkDates(format, startsAt, endsAt, previewStartsAt, previewEndsAt);
    await this.assertPlatformPolicy(currency, buyerPremiumBps);
    await this.assertActiveAuctionLimit(house);
    await this.assertCover(house, input.coverAssetId);

    let slug = input.slug ?? (slugify(input.title) || (input.auctionNumber ? `auction-${input.auctionNumber.toLowerCase()}` : ""));
    if (!slug) slug = `auction-${Date.now().toString(36)}`;
    if (!input.slug) {
      // Generated slugs get a numeric suffix when taken; explicit slugs must be unique.
      const base = slug;
      for (let i = 2; await this.prisma.client.auction.findFirst({ where: { houseId: house.id, slug }, select: { id: true } }); i++) slug = `${base}-${i}`;
    }
    try {
      const row = await this.prisma.client.auction.create({
        data: {
          houseId: house.id,
          slug,
          auctionNumber: input.auctionNumber ?? null,
          title: input.title,
          subtitle: input.subtitle ?? null,
          description: input.description ?? null,
          coverAssetId: input.coverAssetId ?? null,
          format,
          currency,
          timezone: input.timezone ?? d.timezone,
          startsAt,
          endsAt,
          previewStartsAt,
          previewEndsAt,
          location: input.location !== undefined ? input.location : d.location,
          buyerPremiumBps,
          taxRateBps: input.taxRateBps ?? d.taxRateBps,
          taxBase: input.taxBase ?? d.taxBase,
          terms: input.terms !== undefined ? input.terms : d.terms,
          shippingInfo: input.shippingInfo !== undefined ? input.shippingInfo : d.shippingInfo,
          collectionInfo: input.collectionInfo !== undefined ? input.collectionInfo : d.collectionInfo,
          contactInfo: input.contactInfo !== undefined ? input.contactInfo : d.contactInfo,
          registrationRequired: input.registrationRequired ?? d.registrationRequired,
          registrationNotes: input.registrationNotes !== undefined ? input.registrationNotes : d.registrationNotes,
          registrationClosesAt: date(input.registrationClosesAt) ?? null,
          biddingRules: validateRules(input.biddingRules) ?? [],
          createdById: actor.userId,
          updatedById: actor.userId,
        },
        select: { slug: true, id: true },
      });
      await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "auction.created", targetType: "auction", targetId: row.id, requestId, metadata: { slug: row.slug } });
      return this.get(house, row.slug);
    } catch (error) {
      throw this.uniqueViolation(error);
    }
  }

  /**
   * Phase 04.7: a new DRAFT sale built from an existing one of the same house. The house chooses
   * what is copied (details, terms, fees, lots, images). Never copied: bids, instructions,
   * registrations, awards, results, engine/live state, publication history or schedules — the
   * copy starts as an unpublished draft with lots in DRAFT and the engine untouched.
   */
  async duplicate(house: HouseContext, actor: Actor, slug: string, input: AuctionDuplicateDto, requestId: string | null): Promise<ManageAuctionDto> {
    const src = await this.prisma.client.auction.findFirst({ where: { houseId: house.id, slug } });
    if (!src) throw notFound("Auction");
    const copy = input.copy ?? {};
    if (copy.images && !copy.lots) throw invalid("copy.images", "REQUIRES_LOTS");
    const startsAt = date(input.startsAt)!;
    // A timed sale keeps its duration; other dates are specific to the source and are not copied.
    const endsAt = src.endsAt ? new Date(startsAt.getTime() + (src.endsAt.getTime() - src.startsAt.getTime())) : null;
    this.checkDates(src.format, startsAt, endsAt, null, null);
    const d = await this.newAuctionDefaults(house);
    const buyerPremiumBps = copy.fees ? src.buyerPremiumBps : d.buyerPremiumBps;
    await this.assertPlatformPolicy(src.currency, buyerPremiumBps);
    await this.assertActiveAuctionLimit(house);
    const lots = copy.lots
      ? await this.prisma.client.lot.findMany({ where: { auctionId: src.id, houseId: house.id }, orderBy: { sortOrder: "asc" }, include: copy.images ? { images: { orderBy: { position: "asc" } } } : undefined })
      : [];
    const lotLimit = await this.settings.house<number | null>(house.id, "limits.maxLotsPerAuction");
    if (lotLimit !== null && lots.length > lotLimit) throw conflict("HOUSE_LIMIT_LOTS_PER_AUCTION", [{ field: "lots", issue: `LIMIT_${lotLimit}` }]);

    const base = slugify(input.title) || `auction-${Date.now().toString(36)}`;
    let newSlug = base;
    for (let i = 2; await this.prisma.client.auction.findFirst({ where: { houseId: house.id, slug: newSlug }, select: { id: true } }); i++) newSlug = `${base}-${i}`;
    try {
      const created = await this.prisma.client.$transaction(async (tx) => {
        const row = await tx.auction.create({
          data: {
            houseId: house.id,
            slug: newSlug,
            auctionNumber: input.auctionNumber ?? null,
            title: input.title,
            subtitle: copy.details ? src.subtitle : null,
            description: copy.details ? src.description : null,
            coverAssetId: copy.details ? src.coverAssetId : null,
            location: copy.details ? src.location : d.location,
            format: src.format,
            currency: src.currency,
            timezone: src.timezone,
            startsAt,
            endsAt,
            buyerPremiumBps,
            taxRateBps: copy.fees ? src.taxRateBps : d.taxRateBps,
            taxBase: copy.fees ? src.taxBase : d.taxBase,
            biddingRules: copy.fees ? ((src.biddingRules ?? []) as Prisma.InputJsonValue) : [],
            terms: copy.terms ? src.terms : d.terms,
            shippingInfo: copy.terms ? src.shippingInfo : d.shippingInfo,
            collectionInfo: copy.terms ? src.collectionInfo : d.collectionInfo,
            contactInfo: copy.terms ? src.contactInfo : d.contactInfo,
            registrationRequired: copy.terms ? src.registrationRequired : d.registrationRequired,
            registrationNotes: copy.terms ? src.registrationNotes : d.registrationNotes,
            createdById: actor.userId,
            updatedById: actor.userId,
          },
          select: { id: true, slug: true },
        });
        let order = 0;
        for (const lot of lots) {
          order += 10;
          const l = await tx.lot.create({
            data: {
              houseId: house.id,
              auctionId: row.id,
              lotNumber: lot.lotNumber,
              sortOrder: order,
              title: lot.title,
              subtitle: lot.subtitle,
              description: lot.description,
              conditionReport: lot.conditionReport,
              provenance: lot.provenance,
              tags: lot.tags,
              categoryId: lot.categoryId,
              startingPriceMinor: lot.startingPriceMinor,
              estimateLowMinor: lot.estimateLowMinor,
              estimateHighMinor: lot.estimateHighMinor,
              reservePriceMinor: lot.reservePriceMinor,
              internalNotes: lot.internalNotes,
              externalRef: null,
              createdById: actor.userId,
              updatedById: actor.userId,
            },
            select: { id: true },
          });
          const images = (lot as { images?: { assetId: string | null; position: number; storageKey: string; thumbKey: string | null; width: number; height: number; altText: string | null }[] }).images ?? [];
          if (images.length) {
            await tx.lotImage.createMany({ data: images.map((img) => ({ houseId: house.id, lotId: l.id, assetId: img.assetId, position: img.position, storageKey: img.storageKey, thumbKey: img.thumbKey, width: img.width, height: img.height, altText: img.altText })) });
          }
        }
        await this.audit.record(
          { actorUserId: actor.userId, houseId: house.id, action: "auction.duplicated", targetType: "auction", targetId: row.id, requestId, metadata: { from: src.slug, slug: row.slug, copied: Object.keys(copy).filter((k) => copy[k as keyof typeof copy]), lots: lots.length } },
          tx,
        );
        return row;
      });
      return this.get(house, created.slug);
    } catch (error) {
      throw this.uniqueViolation(error);
    }
  }

  private uniqueViolation(error: unknown): unknown {
    const e = error as { code?: string; meta?: { target?: unknown; driverAdapterError?: { cause?: { constraint?: { fields?: string[] } } } } };
    if (e?.code === "P2002") {
      const text = JSON.stringify(e.meta ?? {});
      return conflict(text.includes("auction_number") ? "AUCTION_NUMBER_TAKEN" : text.includes("slug") ? "SLUG_TAKEN" : "DUPLICATE");
    }
    return error;
  }

  async update(house: HouseContext, actor: Actor, slug: string, patch: AuctionPatchDto, requestId: string | null): Promise<ManageAuctionDto> {
    const current = await this.find(house, slug);
    if (current.publicationStatus === "CANCELLED" || current.publicationStatus === "ARCHIVED") throw conflict("AUCTION_LOCKED");
    const published = current.publicationStatus === "PUBLISHED" || current.publicationStatus === "SCHEDULED";
    if (patch.currency && patch.currency !== current.currency && current._count.lots > 0) throw conflict("CURRENCY_LOCKED_LOTS_EXIST");
    if (published && patch.format && patch.format !== current.format) throw conflict("FORMAT_LOCKED_AFTER_PUBLICATION");
    if (published && patch.slug && patch.slug !== current.slug) throw conflict("SLUG_LOCKED_AFTER_PUBLICATION");
    if (patch.coverAssetId !== undefined) await this.assertCover(house, patch.coverAssetId);
    await this.assertPlatformPolicy(patch.currency !== undefined && patch.currency !== current.currency ? patch.currency : undefined, patch.buyerPremiumBps !== undefined && patch.buyerPremiumBps !== current.buyerPremiumBps ? patch.buyerPremiumBps : undefined);

    const startsAt = patch.startsAt ? date(patch.startsAt)! : current.startsAt;
    const endsAt = patch.endsAt !== undefined ? (date(patch.endsAt) ?? null) : current.endsAt;
    const previewStartsAt = patch.previewStartsAt !== undefined ? (date(patch.previewStartsAt) ?? null) : current.previewStartsAt;
    const previewEndsAt = patch.previewEndsAt !== undefined ? (date(patch.previewEndsAt) ?? null) : current.previewEndsAt;
    this.checkDates(patch.format ?? current.format, startsAt, endsAt, previewStartsAt, previewEndsAt);

    const feeChanged = FEE_FIELDS.some((f) => patch[f] !== undefined && patch[f] !== current[f]);
    const data: Prisma.AuctionUncheckedUpdateInput = {
      ...(patch.slug !== undefined ? { slug: patch.slug } : {}),
      ...(patch.auctionNumber !== undefined ? { auctionNumber: patch.auctionNumber } : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.subtitle !== undefined ? { subtitle: patch.subtitle } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.coverAssetId !== undefined ? { coverAssetId: patch.coverAssetId } : {}),
      ...(patch.format !== undefined ? { format: patch.format } : {}),
      ...(patch.currency !== undefined ? { currency: patch.currency } : {}),
      ...(patch.timezone !== undefined ? { timezone: patch.timezone } : {}),
      startsAt,
      endsAt,
      previewStartsAt,
      previewEndsAt,
      ...(patch.location !== undefined ? { location: patch.location } : {}),
      ...(patch.buyerPremiumBps !== undefined ? { buyerPremiumBps: patch.buyerPremiumBps } : {}),
      ...(patch.taxRateBps !== undefined ? { taxRateBps: patch.taxRateBps } : {}),
      ...(patch.taxBase !== undefined ? { taxBase: patch.taxBase } : {}),
      ...(feeChanged ? { feeVersion: { increment: 1 } } : {}),
      ...(patch.terms !== undefined ? { terms: patch.terms } : {}),
      ...(patch.shippingInfo !== undefined ? { shippingInfo: patch.shippingInfo } : {}),
      ...(patch.collectionInfo !== undefined ? { collectionInfo: patch.collectionInfo } : {}),
      ...(patch.contactInfo !== undefined ? { contactInfo: patch.contactInfo } : {}),
      ...(patch.registrationRequired !== undefined ? { registrationRequired: patch.registrationRequired } : {}),
      ...(patch.registrationNotes !== undefined ? { registrationNotes: patch.registrationNotes } : {}),
      ...(patch.registrationClosesAt !== undefined ? { registrationClosesAt: date(patch.registrationClosesAt) ?? null } : {}),
      ...(patch.biddingRules !== undefined ? { biddingRules: validateRules(patch.biddingRules) } : {}),
      updatedById: actor.userId,
    };
    try {
      const row = await this.prisma.client.auction.update({ where: { id: current.id }, data, select: { slug: true } });
      // Phase 04.6: a published sale moved to a later start is a real "postponed" event for its
      // followers (projected into notifications from the audit trail).
      if (current.publicationStatus === "PUBLISHED" && startsAt.getTime() > current.startsAt.getTime()) {
        await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "auction.rescheduled", targetType: "auction", targetId: current.id, requestId, metadata: { from: current.startsAt.toISOString(), to: startsAt.toISOString() } });
      }
      await this.audit.record({
        actorUserId: actor.userId,
        houseId: house.id,
        action: feeChanged ? "auction.fees_changed" : "auction.updated",
        targetType: "auction",
        targetId: current.id,
        requestId,
        metadata: {
          fields: Object.keys(patch),
          published,
          ...(feeChanged ? { before: { buyerPremiumBps: current.buyerPremiumBps, taxRateBps: current.taxRateBps, taxBase: current.taxBase, feeVersion: current.feeVersion }, after: { buyerPremiumBps: patch.buyerPremiumBps ?? current.buyerPremiumBps, taxRateBps: patch.taxRateBps ?? current.taxRateBps, taxBase: patch.taxBase ?? current.taxBase } } : {}),
        },
      });
      return this.get(house, row.slug);
    } catch (error) {
      throw this.uniqueViolation(error);
    }
  }

  /** Deletes a never-published draft auction (and its draft lots). */
  async remove(house: HouseContext, actor: Actor, slug: string, requestId: string | null): Promise<void> {
    const a = await this.find(house, slug);
    if (a.publicationStatus !== "DRAFT" || a.publishedAt) throw conflict("ONLY_UNPUBLISHED_DRAFTS_CAN_BE_DELETED");
    const regs = await this.prisma.client.bidderRegistration.count({ where: { auctionId: a.id } });
    if (regs > 0) throw conflict("REGISTRATIONS_EXIST");
    await this.prisma.client.$transaction(async (tx) => {
      await tx.lot.deleteMany({ where: { auctionId: a.id, houseId: house.id } });
      await tx.catalogImport.deleteMany({ where: { auctionId: a.id } });
      await tx.auctionPublicationEvent.deleteMany({ where: { auctionId: a.id } });
      await tx.auction.delete({ where: { id: a.id } });
      await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "auction.deleted", targetType: "auction", targetId: a.id, requestId, metadata: { slug } }, tx);
    });
  }

  /* ---------------------------------------------------------------- */
  /* Publishing                                                        */
  /* ---------------------------------------------------------------- */

  async check(house: HouseContext, slug: string): Promise<PublicationCheckDto> {
    const a = await this.find(house, slug);
    const houseRow = await this.prisma.client.auctionHouse.findUniqueOrThrow({ where: { id: house.id }, select: { status: true, isExternalHistorical: true, rightsStatus: true } });
    const lots = await this.prisma.client.lot.findMany({
      where: { auctionId: a.id },
      select: { lotNumber: true, title: true, startingPriceMinor: true, publicationStatus: true, status: true, _count: { select: { images: true } } },
      orderBy: { sortOrder: "asc" },
    });
    const issues: PublicationIssueDto[] = [];
    if (houseRow.status !== "ACTIVE") issues.push({ severity: "error", code: "HOUSE_SUSPENDED" });
    // Imported historical content is publishable only with recorded reuse authorization.
    if (houseRow.isExternalHistorical && houseRow.rightsStatus !== "AUTHORIZED") issues.push({ severity: "error", code: "RIGHTS_NOT_AUTHORIZED" });
    if (a.format === "TIMED" && !a.endsAt) issues.push({ severity: "error", code: "TIMED_MISSING_END", field: "endsAt" });
    if (a.startsAt < new Date()) issues.push({ severity: "warning", code: "START_IN_PAST", field: "startsAt" });
    if (!a.description) issues.push({ severity: "warning", code: "MISSING_DESCRIPTION", field: "description" });
    if (!a.terms) issues.push({ severity: "warning", code: "MISSING_TERMS", field: "terms" });
    const active = lots.filter((l) => l.status !== "WITHDRAWN");
    if (active.length === 0) issues.push({ severity: "error", code: "NO_LOTS" });
    for (const l of active) {
      if (l._count.images === 0) issues.push({ severity: "warning", code: "LOT_MISSING_IMAGE", lotNumber: l.lotNumber });
      if (l.startingPriceMinor === 0n) issues.push({ severity: "warning", code: "LOT_ZERO_STARTING_PRICE", lotNumber: l.lotNumber });
    }
    return {
      canPublish: !issues.some((i) => i.severity === "error"),
      issues,
      draftLotCount: lots.filter((l) => l.publicationStatus === "DRAFT").length,
      publishableLotCount: active.length,
    };
  }

  private assertTransition(from: AuctionPublicationStatus, to: AuctionPublicationStatus): void {
    if (!TRANSITIONS[from].includes(to)) throw conflict(`INVALID_TRANSITION_${from}_TO_${to}`);
  }

  /** Publishes now (all draft lots go public with the auction) or schedules a future publication. */
  async publish(house: HouseContext, actor: Actor, slug: string, body: { confirm: boolean; publishAt?: string }, requestId: string | null): Promise<ManageAuctionDto> {
    if (body.confirm !== true) throw invalid("confirm", "CONFIRMATION_REQUIRED");
    const a = await this.find(house, slug);
    const check = await this.check(house, slug);
    if (!check.canPublish) throw conflict("PUBLICATION_BLOCKED", check.issues.filter((i) => i.severity === "error").map((i) => ({ field: i.field ?? i.lotNumber ?? "auction", issue: i.code })));

    const publishAt = body.publishAt ? new Date(body.publishAt) : null;
    if (publishAt && publishAt.getTime() > Date.now() + 5_000) {
      this.assertTransition(a.publicationStatus, "SCHEDULED");
      await this.prisma.client.$transaction(async (tx) => {
        await tx.auction.update({ where: { id: a.id }, data: { publicationStatus: "SCHEDULED", publishAt, updatedById: actor.userId } });
        await tx.auctionPublicationEvent.create({ data: { auctionId: a.id, houseId: house.id, actorUserId: actor.userId, fromStatus: a.publicationStatus, toStatus: "SCHEDULED", note: `publishAt=${publishAt.toISOString()}` } });
        await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "auction.scheduled", targetType: "auction", targetId: a.id, requestId, metadata: { publishAt: publishAt.toISOString() } }, tx);
      });
      return this.get(house, slug);
    }
    this.assertTransition(a.publicationStatus, "PUBLISHED");
    await this.publishNow(a.id, house.id, actor.userId, a.publicationStatus, requestId);
    return this.get(house, slug);
  }

  /**
   * Makes the auction and its draft (non-withdrawn) lots public atomically. The conditional
   * update makes this idempotent across API instances (used by the scheduler too).
   */
  async publishNow(auctionId: string, houseId: string, actorUserId: string | null, from: AuctionPublicationStatus, requestId: string | null): Promise<boolean> {
    return this.prisma.client.$transaction(async (tx) => {
      const now = new Date();
      const moved = await tx.auction.updateMany({ where: { id: auctionId, publicationStatus: from }, data: { publicationStatus: "PUBLISHED", publishedAt: now, publishAt: null, ...(actorUserId ? { updatedById: actorUserId } : {}) } });
      if (moved.count !== 1) return false;
      const lots = await tx.lot.updateMany({ where: { auctionId, publicationStatus: "DRAFT", status: { not: "WITHDRAWN" } }, data: { publicationStatus: "PUBLISHED", publishedAt: now } });
      await tx.auctionPublicationEvent.create({ data: { auctionId, houseId, actorUserId, fromStatus: from, toStatus: "PUBLISHED", lotCount: lots.count, note: actorUserId ? null : "scheduled" } });
      await this.audit.record({ actorUserId, houseId, action: "auction.published", targetType: "auction", targetId: auctionId, requestId, metadata: { lotsPublished: lots.count, scheduled: !actorUserId } }, tx);
      return true;
    });
  }

  async transition(house: HouseContext, actor: Actor, slug: string, to: "DRAFT" | "CANCELLED" | "ARCHIVED", note: string | null, requestId: string | null): Promise<ManageAuctionDto> {
    const a = await this.find(house, slug);
    this.assertTransition(a.publicationStatus, to);
    if (to === "DRAFT" && a.publicationStatus === "PUBLISHED") {
      // Protect published records: an auction people may already have acted on cannot be pulled back.
      if (a.runState !== "UPCOMING") throw conflict("AUCTION_ALREADY_RUNNING");
      const regs = await this.prisma.client.bidderRegistration.count({ where: { auctionId: a.id, status: { notIn: ["WITHDRAWN", "DECLINED"] } } });
      if (regs > 0) throw conflict("REGISTRATIONS_EXIST_CANCEL_INSTEAD");
    }
    if (to === "ARCHIVED" && a.publicationStatus === "PUBLISHED" && a.runState !== "CLOSED" && a.runState !== "CANCELLED") throw conflict("ONLY_CLOSED_AUCTIONS_CAN_BE_ARCHIVED");
    // Package 03: a sale in execution is cancelled through the engine (closes lots and instructions).
    if (to === "CANCELLED" && ["PRE_BIDDING", "OPEN", "PAUSED"].includes(a.runState)) throw conflict("USE_AUCTION_ENGINE_CANCEL");
    if (to === "CANCELLED" && !note) throw invalid("note", "REASON_REQUIRED");
    await this.prisma.client.$transaction(async (tx) => {
      await tx.auction.update({ where: { id: a.id }, data: { publicationStatus: to, ...(to === "DRAFT" ? { publishAt: null } : {}), updatedById: actor.userId } });
      await tx.auctionPublicationEvent.create({ data: { auctionId: a.id, houseId: house.id, actorUserId: actor.userId, fromStatus: a.publicationStatus, toStatus: to, note } });
      await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: `auction.${to === "DRAFT" ? "unpublished" : to.toLowerCase()}`, targetType: "auction", targetId: a.id, requestId, metadata: { from: a.publicationStatus, note } }, tx);
    });
    return this.get(house, slug);
  }

  async history(house: HouseContext, slug: string): Promise<PublicationEventDto[]> {
    const a = await this.find(house, slug);
    const rows = await this.prisma.client.auctionPublicationEvent.findMany({ where: { auctionId: a.id }, orderBy: { occurredAt: "desc" } });
    const users = await this.prisma.client.user.findMany({ where: { id: { in: rows.map((r) => r.actorUserId).filter((x): x is string => !!x) } }, select: { id: true, name: true, email: true } });
    const byId = new Map(users.map((u) => [u.id, u]));
    return rows.map((r) => ({
      fromStatus: r.fromStatus,
      toStatus: r.toStatus,
      actor: r.actorUserId && byId.get(r.actorUserId) ? { name: byId.get(r.actorUserId)!.name, email: byId.get(r.actorUserId)!.email } : null,
      lotCount: r.lotCount,
      note: r.note,
      occurredAt: r.occurredAt.toISOString(),
    }));
  }

  /**
   * Private preview: the auction and ALL its non-withdrawn lots rendered through the PUBLIC
   * mapper (so confidential fields can never appear), as they will look once published.
   */
  async preview(house: HouseContext, slug: string): Promise<{ auction: AuctionDetailDto; lots: LotDetailDto[]; publicationStatus: AuctionPublicationStatus }> {
    const a = await this.find(house, slug);
    const row = await this.prisma.client.auction.findUniqueOrThrow({ where: { id: a.id }, select: auctionDetailSelect });
    const asPublished = { ...row, publicationStatus: "PUBLISHED" as const };
    const lots = await this.prisma.client.lot.findMany({ where: { auctionId: a.id, status: { not: "WITHDRAWN" } }, orderBy: { sortOrder: "asc" }, select: lotDetailSelect, take: 500 });
    return {
      publicationStatus: a.publicationStatus,
      auction: { ...this.publicMapper.auctionDetail(asPublished), lotCount: lots.length },
      lots: lots.map((l, i) => this.publicMapper.lotDetail({ ...l, auction: { ...l.auction, publicationStatus: "PUBLISHED" } }, lots[i - 1]?.lotNumber ?? null, lots[i + 1]?.lotNumber ?? null)),
    };
  }

  /** Scheduler entry point: publishes every SCHEDULED auction whose time has come. */
  async publishDue(now = new Date()): Promise<number> {
    const due = await this.prisma.client.auction.findMany({
      where: { publicationStatus: "SCHEDULED", publishAt: { lte: now }, house: { status: "ACTIVE" } },
      select: { id: true, houseId: true },
      take: 100,
    });
    let published = 0;
    for (const a of due) if (await this.publishNow(a.id, a.houseId, null, "SCHEDULED", null)) published++;
    return published;
  }
}
