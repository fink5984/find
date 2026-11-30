import { Injectable } from "@nestjs/common";
import type { IncrementRuleDto, ManageAuctionDto, ManageAuctionSummaryDto, ManageLotDto } from "@find/contracts";
import { type Prisma } from "@find/db";
import { money } from "../catalog/catalog.mapper.js";
import { MediaUrlService } from "../media/media-url.service.js";

export const manageAuctionSummarySelect = {
  id: true,
  slug: true,
  auctionNumber: true,
  title: true,
  format: true,
  publicationStatus: true,
  runState: true,
  startsAt: true,
  endsAt: true,
  publishAt: true,
  timezone: true,
  currency: true,
  updatedAt: true,
  coverAsset: { select: { status: true, displayKey: true, thumbKey: true, width: true, height: true } },
  lots: { orderBy: { sortOrder: "asc" }, take: 1, select: { images: { orderBy: { position: "asc" }, take: 1, select: { storageKey: true, thumbKey: true, width: true, height: true, altText: true } } } },
  _count: { select: { lots: true, registrations: { where: { status: { in: ["PENDING", "INFO_REQUESTED"] } } } } },
} as const satisfies Prisma.AuctionSelect;

export const manageAuctionSelect = {
  ...manageAuctionSummarySelect,
  subtitle: true,
  description: true,
  coverAssetId: true,
  location: true,
  previewStartsAt: true,
  previewEndsAt: true,
  buyerPremiumBps: true,
  taxRateBps: true,
  taxBase: true,
  feeVersion: true,
  terms: true,
  shippingInfo: true,
  collectionInfo: true,
  contactInfo: true,
  registrationRequired: true,
  registrationNotes: true,
  registrationClosesAt: true,
  biddingRules: true,
  publishedAt: true,
  createdAt: true,
} as const satisfies Prisma.AuctionSelect;

export const manageLotSelect = {
  id: true,
  lotNumber: true,
  sortOrder: true,
  title: true,
  subtitle: true,
  description: true,
  conditionReport: true,
  provenance: true,
  tags: true,
  startingPriceMinor: true,
  estimateLowMinor: true,
  estimateHighMinor: true,
  reservePriceMinor: true,
  internalNotes: true,
  externalRef: true,
  status: true,
  publicationStatus: true,
  createdAt: true,
  updatedAt: true,
  category: { select: { slug: true, nameHe: true, nameEn: true } },
  auction: { select: { currency: true } },
  images: { orderBy: { position: "asc" }, select: { id: true, assetId: true, position: true, storageKey: true, thumbKey: true, width: true, height: true, altText: true } },
} as const satisfies Prisma.LotSelect;

type SummaryRow = Prisma.AuctionGetPayload<{ select: typeof manageAuctionSummarySelect }>;
type AuctionRow = Prisma.AuctionGetPayload<{ select: typeof manageAuctionSelect }>;
type LotRow = Prisma.LotGetPayload<{ select: typeof manageLotSelect }>;

@Injectable()
export class ManageMapper {
  constructor(private readonly media: MediaUrlService) {}

  auctionSummary(row: SummaryRow, publishedLotCount: number): ManageAuctionSummaryDto {
    const firstImage = row.lots[0]?.images[0];
    const cover =
      row.coverAsset?.status === "READY" && row.coverAsset.displayKey && row.coverAsset.width && row.coverAsset.height
        ? this.media.toDto({ storageKey: row.coverAsset.displayKey, thumbKey: row.coverAsset.thumbKey, width: row.coverAsset.width, height: row.coverAsset.height, altText: row.title }, row.title)
        : firstImage
          ? this.media.toDto(firstImage, row.title)
          : null;
    return {
      id: row.id,
      slug: row.slug,
      auctionNumber: row.auctionNumber,
      title: row.title,
      format: row.format,
      publicationStatus: row.publicationStatus,
      runState: row.runState,
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt?.toISOString() ?? null,
      publishAt: row.publishAt?.toISOString() ?? null,
      timezone: row.timezone,
      currency: row.currency,
      lotCount: row._count.lots,
      publishedLotCount,
      pendingRegistrations: row._count.registrations,
      coverImage: cover,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  auction(row: AuctionRow, publishedLotCount: number): ManageAuctionDto {
    return {
      ...this.auctionSummary(row, publishedLotCount),
      subtitle: row.subtitle,
      description: row.description,
      coverAssetId: row.coverAssetId,
      location: row.location,
      previewStartsAt: row.previewStartsAt?.toISOString() ?? null,
      previewEndsAt: row.previewEndsAt?.toISOString() ?? null,
      buyerPremiumBps: row.buyerPremiumBps,
      taxRateBps: row.taxRateBps,
      taxBase: row.taxBase,
      feeVersion: row.feeVersion,
      terms: row.terms,
      shippingInfo: row.shippingInfo,
      collectionInfo: row.collectionInfo,
      contactInfo: row.contactInfo,
      registrationRequired: row.registrationRequired,
      registrationNotes: row.registrationNotes,
      registrationClosesAt: row.registrationClosesAt?.toISOString() ?? null,
      biddingRules: Array.isArray(row.biddingRules) ? (row.biddingRules as unknown as IncrementRuleDto[]) : [],
      publishedAt: row.publishedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  lot(row: LotRow): ManageLotDto {
    const c = row.auction.currency;
    return {
      id: row.id,
      lotNumber: row.lotNumber,
      sortOrder: row.sortOrder,
      title: row.title,
      subtitle: row.subtitle,
      description: row.description,
      conditionReport: row.conditionReport,
      provenance: row.provenance,
      tags: row.tags,
      category: row.category ? { slug: row.category.slug, name: { he: row.category.nameHe, en: row.category.nameEn } } : null,
      startingPrice: money(row.startingPriceMinor, c),
      estimateLow: row.estimateLowMinor === null ? null : money(row.estimateLowMinor, c),
      estimateHigh: row.estimateHighMinor === null ? null : money(row.estimateHighMinor, c),
      reservePrice: row.reservePriceMinor === null ? null : money(row.reservePriceMinor, c),
      internalNotes: row.internalNotes,
      externalRef: row.externalRef,
      status: row.status,
      publicationStatus: row.publicationStatus,
      images: row.images.map((img) => ({
        ...this.media.toDto(img, row.title),
        id: img.id,
        assetId: img.assetId,
        position: img.position,
        thumbnailUrl: img.thumbKey ? this.media.url(img.thumbKey) : null,
      })),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
