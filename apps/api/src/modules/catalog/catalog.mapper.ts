import { Injectable } from "@nestjs/common";
import {
  minorToString,
  type AuctionDetailDto,
  type AuctionRefDto,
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
} as const satisfies Prisma.AuctionSelect;

export const lotSummarySelect = {
  lotNumber: true,
  title: true,
  status: true,
  startingPriceMinor: true,
  estimateLowMinor: true,
  estimateHighMinor: true,
  soldPriceMinor: true,
  house: { select: houseRefSelect },
  auction: { select: auctionRefSelect },
  category: { select: categoryRefSelect },
  images: { orderBy: { position: "asc" }, take: 1, select: imageSelect },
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
    };
  }

  lotSummary(row: LotSummaryRow): LotSummaryDto {
    const currency = row.auction.currency;
    const primary = row.images[0];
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
      soldPrice: row.status === "SOLD" && row.soldPriceMinor !== null ? money(row.soldPriceMinor, currency) : null,
      primaryImage: primary ? this.media.toDto(primary, row.title) : null,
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
