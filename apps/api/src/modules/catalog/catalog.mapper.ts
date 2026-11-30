import { Injectable } from "@nestjs/common";
import {
  minorToString,
  type AuctionDetailDto,
  type AuctionPhase,
  type AuctionRefDto,
  type LotResultDto,
  type AuctionSummaryDto,
  type CategoryRefDto,
  type ImageDto,
  type LotDetailDto,
  type LotSummaryDto,
  type MoneyDto,
  type PublicAuctionStatus,
} from "@find/contracts";
import { type Prisma } from "@find/db";
import { MediaUrlService } from "../media/media-url.service.js";

/* ------------------------------------------------------------------ */
/* Select shapes: the ONLY columns public queries read.                */
/* Internal ids, house_id, publication status etc. are never selected */
/* into DTO fields.                                                    */
/* ------------------------------------------------------------------ */

const imageSelect = { storageKey: true, thumbKey: true, width: true, height: true, altText: true } as const satisfies Prisma.LotImageSelect;
const houseRefSelect = { slug: true, name: true } as const satisfies Prisma.AuctionHouseSelect;
const houseLogoSelect = {
  slug: true,
  name: true,
  logoAsset: { select: { displayKey: true, thumbKey: true, width: true, height: true, status: true } },
} as const satisfies Prisma.AuctionHouseSelect;
const categoryRefSelect = { slug: true, nameHe: true, nameEn: true } as const satisfies Prisma.CategorySelect;
const auctionRefSelect = {
  slug: true,
  title: true,
  publicationStatus: true,
  runState: true,
  format: true,
  startsAt: true,
  timezone: true,
  currency: true,
  isExternalHistorical: true,
} as const satisfies Prisma.AuctionSelect;

export const lotSummarySelect = {
  lotNumber: true,
  title: true,
  status: true,
  startingPriceMinor: true,
  estimateLowMinor: true,
  estimateHighMinor: true,
  soldPriceMinor: true,
  soldPriceBasis: true,
  resultStatus: true,
  house: { select: houseRefSelect },
  auction: { select: auctionRefSelect },
  category: { select: categoryRefSelect },
  images: { orderBy: { position: "asc" }, take: 1, select: imageSelect },
  // Public engine state only (current accepted price, count, outcome) — never leader / reserve.
  biddingState: { select: { currentPriceMinor: true, bidCount: true, outcome: true } },
} as const satisfies Prisma.LotSelect;

export const lotDetailSelect = {
  ...lotSummarySelect,
  description: true,
  subtitle: true,
  conditionReport: true,
  provenance: true,
  tags: true,
  sortOrder: true,
  auctionId: true,
  images: { orderBy: { position: "asc" }, select: imageSelect },
} as const satisfies Prisma.LotSelect;

export const auctionSummarySelect = {
  slug: true,
  title: true,
  format: true,
  publicationStatus: true,
  runState: true,
  isExternalHistorical: true,
  coverAsset: { select: { displayKey: true, thumbKey: true, width: true, height: true, status: true } },
  startsAt: true,
  endsAt: true,
  timezone: true,
  currency: true,
  location: true,
  registrationRequired: true,
  registrationClosesAt: true,
  house: { select: houseLogoSelect },
  _count: { select: { lots: { where: { publicationStatus: "PUBLISHED" } } } },
  lots: {
    where: { publicationStatus: "PUBLISHED" },
    orderBy: { sortOrder: "asc" },
    take: 1,
    select: { title: true, images: { orderBy: { position: "asc" }, take: 1, select: imageSelect } },
  },
} as const satisfies Prisma.AuctionSelect;

export const auctionDetailSelect = {
  ...auctionSummarySelect,
  description: true,
  subtitle: true,
  auctionNumber: true,
  previewStartsAt: true,
  previewEndsAt: true,
  buyerPremiumBps: true,
  taxRateBps: true,
  taxBase: true,
  terms: true,
  shippingInfo: true,
  collectionInfo: true,
  contactInfo: true,
  registrationRequired: true,
  registrationNotes: true,
  registrationClosesAt: true,
} as const satisfies Prisma.AuctionSelect;

type LotSummaryRow = Prisma.LotGetPayload<{ select: typeof lotSummarySelect }>;
type LotDetailRow = Prisma.LotGetPayload<{ select: typeof lotDetailSelect }>;
type AuctionSummaryRow = Prisma.AuctionGetPayload<{ select: typeof auctionSummarySelect }>;
type AuctionDetailRow = Prisma.AuctionGetPayload<{ select: typeof auctionDetailSelect }>;
type AuctionRefRow = Prisma.AuctionGetPayload<{ select: typeof auctionRefSelect }>;
type CategoryRefRow = Prisma.CategoryGetPayload<{ select: typeof categoryRefSelect }>;

export function money(amountMinor: bigint, currency: string): MoneyDto {
  return { amountMinor: minorToString(amountMinor), currency };
}

/**
 * Public status derived from (publication status, run state). Defence in depth: refuses to
 * serialise an auction that is not PUBLISHED even if a query regressed.
 */
export function publicStatus(publicationStatus: string, runState: string): PublicAuctionStatus {
  if (publicationStatus !== "PUBLISHED") throw new Error(`Refusing to serialise non-public auction (${publicationStatus})`);
  switch (runState) {
    case "PRE_BIDDING":
      return "PRE_BIDDING";
    case "CANCELLED":
      return "CANCELLED";
    case "OPEN":
      return "OPEN";
    case "PAUSED":
      return "PAUSED";
    case "CLOSED":
      return "CLOSED";
    default:
      return "PUBLISHED";
  }
}

/**
 * Phase 04.6 display phase, from the authoritative publication / engine state only. A sale whose
 * scheduled time has passed but whose engine has not started stays UPCOMING (never "ended" by date).
 */
export function auctionPhase(a: { runState: string; isExternalHistorical: boolean }): AuctionPhase {
  if (a.isExternalHistorical) return "HISTORICAL";
  switch (a.runState) {
    case "PRE_BIDDING":
      return "PRE_BIDDING";
    case "OPEN":
      return "LIVE";
    case "PAUSED":
      return "PAUSED";
    case "CLOSED":
      return "ENDED";
    case "CANCELLED":
      return "CANCELLED";
    default:
      return "UPCOMING";
  }
}

const ACTIVE_PHASES: ReadonlySet<AuctionPhase> = new Set(["PRE_BIDDING", "LIVE", "PAUSED"]);
const TERMINAL_LOT: ReadonlySet<string> = new Set(["SOLD", "UNSOLD", "WITHDRAWN", "CANCELLED"]);

/** Whether the phase accepts bids or advance bids (engine-backed sales only). */
export function isBiddingPhase(phase: AuctionPhase): boolean {
  return ACTIVE_PHASES.has(phase);
}

/**
 * Authoritative public result of a lot. Never infers "unsold" from a missing price, never shows
 * the opening price as a result and never invents a price.
 */
export function lotResult(row: {
  status: string;
  resultStatus: string | null;
  soldPriceMinor: bigint | null;
  soldPriceBasis: string | null;
  auction: { currency: string; runState: string; isExternalHistorical: boolean };
  biddingState: { currentPriceMinor: bigint | null; outcome: string | null } | null;
}): LotResultDto | null {
  const currency = row.auction.currency;
  const phase = auctionPhase(row.auction);
  if (row.auction.isExternalHistorical) {
    const rs = row.resultStatus ?? (TERMINAL_LOT.has(row.status) ? row.status : null);
    switch (rs) {
      case "SOLD": {
        const price = row.soldPriceMinor !== null ? money(row.soldPriceMinor, currency) : null;
        const basis = price ? ((row.soldPriceBasis as LotResultDto["priceBasis"]) ?? "UNSPECIFIED") : null;
        return { state: "SOLD", price, priceBasis: basis };
      }
      case "UNSOLD":
        return { state: "UNSOLD", price: null, priceBasis: null };
      case "WITHDRAWN":
      case "CANCELLED":
        return { state: "WITHDRAWN", price: null, priceBasis: null };
      default:
        return { state: "UNKNOWN", price: null, priceBasis: null };
    }
  }
  switch (row.status) {
    case "SOLD": {
      const hammer = row.soldPriceMinor ?? (row.biddingState?.outcome === "SOLD" ? row.biddingState.currentPriceMinor : null);
      return { state: "SOLD", price: hammer !== null ? money(hammer, currency) : null, priceBasis: hammer !== null ? "HAMMER" : null };
    }
    case "UNSOLD":
      return { state: "UNSOLD", price: null, priceBasis: null };
    case "WITHDRAWN":
    case "CANCELLED":
      return { state: "WITHDRAWN", price: null, priceBasis: null };
    default:
      // The sale is over but this lot has no recorded outcome.
      return phase === "ENDED" ? { state: "UNKNOWN", price: null, priceBasis: null } : null;
  }
}

@Injectable()
export class CatalogMapper {
  constructor(private readonly media: MediaUrlService) {}

  /** Image of a READY media asset (auction cover, house logo); null when absent or not ready. */
  assetImage(asset: { displayKey: string | null; thumbKey: string | null; width: number | null; height: number | null; status: string } | null, alt: string): ImageDto | null {
    if (asset?.status !== "READY" || !asset.displayKey || !asset.width || !asset.height) return null;
    return this.media.toDto({ storageKey: asset.displayKey, thumbKey: asset.thumbKey, width: asset.width, height: asset.height, altText: alt }, alt);
  }

  categoryRef(row: CategoryRefRow | null): CategoryRefDto | null {
    return row ? { slug: row.slug, name: { he: row.nameHe, en: row.nameEn } } : null;
  }

  auctionRef(row: AuctionRefRow): AuctionRefDto {
    return {
      slug: row.slug,
      title: row.title,
      status: publicStatus(row.publicationStatus, row.runState),
      format: row.format,
      startsAt: row.startsAt.toISOString(),
      timezone: row.timezone,
      phase: auctionPhase(row),
    };
  }

  lotSummary(row: LotSummaryRow): LotSummaryDto {
    const currency = row.auction.currency;
    const primary = row.images[0];
    const result = lotResult(row);
    const phase = auctionPhase(row.auction);
    const live = isBiddingPhase(phase) && !TERMINAL_LOT.has(row.status) && row.biddingState !== null;
    return {
      lotNumber: row.lotNumber,
      title: row.title,
      status: row.status,
      house: { slug: row.house.slug, name: row.house.name },
      auction: this.auctionRef(row.auction),
      category: this.categoryRef(row.category),
      startingPrice: money(row.startingPriceMinor, currency),
      estimateLow: row.estimateLowMinor === null ? null : money(row.estimateLowMinor, currency),
      estimateHigh: row.estimateHighMinor === null ? null : money(row.estimateHighMinor, currency),
      soldPrice: result?.state === "SOLD" ? result.price : null,
      primaryImage: primary ? this.media.toDto(primary, row.title) : null,
      result,
      currentBid: live && row.biddingState?.currentPriceMinor != null ? money(row.biddingState.currentPriceMinor, currency) : null,
      bidCount: live ? (row.biddingState?.bidCount ?? 0) : null,
    };
  }

  lotDetail(row: LotDetailRow, previousLotNumber: string | null, nextLotNumber: string | null): LotDetailDto {
    return {
      ...this.lotSummary(row),
      description: row.description,
      subtitle: row.subtitle,
      conditionReport: row.conditionReport,
      provenance: row.provenance,
      tags: row.tags,
      images: row.images.map((image) => this.media.toDto(image, row.title)),
      previousLotNumber,
      nextLotNumber,
    };
  }

  auctionSummary(row: AuctionSummaryRow): AuctionSummaryDto {
    const cover = row.lots[0];
    const coverImage = cover?.images[0];
    const ownCover = this.assetImage(row.coverAsset, row.title);
    return {
      slug: row.slug,
      title: row.title,
      house: { slug: row.house.slug, name: row.house.name, logo: this.assetImage(row.house.logoAsset, row.house.name) },
      format: row.format,
      status: publicStatus(row.publicationStatus, row.runState),
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt?.toISOString() ?? null,
      timezone: row.timezone,
      currency: row.currency,
      location: row.location,
      lotCount: row._count.lots,
      phase: auctionPhase(row),
      isHistorical: row.isExternalHistorical,
      registrationOpen: !row.isExternalHistorical && ["UPCOMING", "PRE_BIDDING", "LIVE", "PAUSED"].includes(auctionPhase(row)) && (row.registrationClosesAt === null || row.registrationClosesAt.getTime() > Date.now()),
      // Imported historical auctions never borrow lot 1's photo as the auction image.
      coverImage: ownCover ?? (!row.isExternalHistorical && cover && coverImage ? this.media.toDto(coverImage, cover.title) : null),
    };
  }

  auctionDetail(row: AuctionDetailRow): AuctionDetailDto {
    return {
      ...this.auctionSummary(row),
      description: row.description,
      subtitle: row.subtitle,
      auctionNumber: row.auctionNumber,
      previewStartsAt: row.previewStartsAt?.toISOString() ?? null,
      previewEndsAt: row.previewEndsAt?.toISOString() ?? null,
      buyerPremiumBps: row.buyerPremiumBps,
      taxRateBps: row.taxRateBps,
      taxBase: row.taxBase,
      terms: row.terms,
      shippingInfo: row.shippingInfo,
      collectionInfo: row.collectionInfo,
      contactInfo: row.contactInfo,
      registrationRequired: row.registrationRequired,
      registrationNotes: row.registrationNotes,
      registrationClosesAt: row.registrationClosesAt?.toISOString() ?? null,
    };
  }
}
