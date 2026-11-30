/**
 * @find/contracts — the public API contract.
 *
 * Rules:
 * - These are *safe DTOs*. They never mirror raw database records and never
 *   carry internal-only fields (tenant ids, publication workflow state,
 *   reserves, staff notes, contact details).
 * - Money is always integer minor units as a decimal *string* plus an
 *   ISO 4217 currency code. Never a JS number.
 * - Timestamps are ISO-8601 UTC strings; display timezone is an IANA name.
 */

export * from "./money.js";
export * from "./query.js";
export * from "./permissions.js";
export * from "./manage.js";
export * from "./bidding.js";
export * from "./live.js";
export * from "./settings.js";
export * from "./admin.js";
export * from "./account.js";

import type { BiddingErrorCode } from "./bidding.js";

/* ------------------------------------------------------------------ */
/* Shared primitives                                                   */
/* ------------------------------------------------------------------ */

/** Integer minor units (e.g. cents) serialised as a base-10 string. */
export interface MoneyDto {
  /** Base-10 integer string, e.g. "150000" for 1,500.00 USD. */
  amountMinor: string;
  /** ISO 4217 alphabetic code, e.g. "USD", "ILS", "EUR". */
  currency: string;
}

export interface PageDto<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

/** Every non-2xx response from the API has this shape. */
export interface ApiErrorDto {
  error: {
    /** Stable machine-readable code, e.g. "NOT_FOUND", "VALIDATION_FAILED". */
    code: ApiErrorCode;
    /** Human-readable (English) message. Not for display to end users. */
    message: string;
    /** Optional per-field validation details. */
    details?: { field: string; issue: string }[];
    /** Correlates with the server log line. */
    requestId?: string;
  };
}

export type ApiErrorCode =
  | "VALIDATION_FAILED"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "CONFLICT"
  | "NOT_FOUND"
  | "RATE_LIMITED"
  | "SERVICE_UNAVAILABLE"
  | "INTERNAL_ERROR"
  /* Package 03: auction engine (see BIDDING_ERROR_CODES). */
  | BiddingErrorCode;

/* ------------------------------------------------------------------ */
/* Enumerations exposed publicly                                       */
/* ------------------------------------------------------------------ */

/**
 * Auction lifecycle states that may appear in public responses (unpublished auctions never do).
 * PUBLISHED = published, not yet running; PRE_BIDDING = advance (absentee) bidding is open;
 * CANCELLED = the sale was cancelled by the house after publication (package 03 engine state).
 */
export const PUBLIC_AUCTION_STATUSES = ["PUBLISHED", "PRE_BIDDING", "OPEN", "PAUSED", "CLOSED", "CANCELLED"] as const;
export type PublicAuctionStatus = (typeof PUBLIC_AUCTION_STATUSES)[number];

export const AUCTION_FORMATS = ["LIVE", "TIMED"] as const;
export type AuctionFormat = (typeof AUCTION_FORMATS)[number];

/** Lot execution states (docs/AUCTION_STATE_MACHINE.md). QUEUED = pending. */
export const LOT_STATUSES = ["QUEUED", "PRE_BIDDING", "OPEN", "PAUSED", "CLOSING", "SOLD", "UNSOLD", "WITHDRAWN", "CANCELLED"] as const;
export type LotStatus = (typeof LOT_STATUSES)[number];

/* ------------------------------------------------------------------ */
/* Resources                                                           */
/* ------------------------------------------------------------------ */

export interface CategoryDto {
  slug: string;
  /** Localised names; the platform taxonomy is maintained in both UI languages. */
  name: { he: string; en: string };
  /** Number of publicly visible lots in this category. */
  lotCount: number;
}

export interface HouseSummaryDto {
  slug: string;
  name: string;
  /** House logo, when one has been uploaded. */
  logo?: ImageDto | null;
  city: string | null;
  /** ISO 3166-1 alpha-2. */
  countryCode: string | null;
  /** Count of publicly visible auctions. */
  auctionCount: number;
}

export interface HouseDetailDto extends HouseSummaryDto {
  description: string | null;
  websiteUrl: string | null;
  /** IANA timezone used to display this house's schedules. */
  timezone: string;
  /** Phase 04.5: optional cover image of the house profile. */
  cover?: ImageDto | null;
}

export interface HouseRefDto {
  slug: string;
  name: string;
  /** House logo, when one has been uploaded. */
  logo?: ImageDto | null;
}

export interface ImageDto {
  /** Absolute or root-relative URL. */
  url: string;
  /** Small derivative for grids and thumbnails (uploaded images only). */
  thumbnailUrl?: string | null;
  width: number;
  height: number;
  alt: string;
}

export interface AuctionSummaryDto {
  slug: string;
  title: string;
  house: HouseRefDto;
  format: AuctionFormat;
  status: PublicAuctionStatus;
  /** ISO-8601 UTC. */
  startsAt: string;
  /** ISO-8601 UTC, timed auctions only. */
  endsAt: string | null;
  /** IANA timezone for display. */
  timezone: string;
  /** ISO 4217 — one bidding currency per sale. */
  currency: string;
  location: string | null;
  lotCount: number;
  coverImage: ImageDto | null;
  /**
   * Phase 04.6: display phase computed by the API from the authoritative publication and engine
   * states (never from the date alone). Optional for compatibility with older API versions.
   */
  phase?: AuctionPhase;
  /** Imported historical sale (not conducted on FIND; never biddable). */
  isHistorical?: boolean;
  /** Whether bidder registration is currently accepted for this sale. */
  registrationOpen?: boolean;
}

export const AUCTION_PHASES = ["UPCOMING", "PRE_BIDDING", "LIVE", "PAUSED", "ENDED", "CANCELLED", "HISTORICAL"] as const;
export type AuctionPhase = (typeof AUCTION_PHASES)[number];

export interface AuctionDetailDto extends AuctionSummaryDto {
  description: string | null;
  /* Package 02 additions (all optional for compatibility). */
  subtitle?: string | null;
  auctionNumber?: string | null;
  previewStartsAt?: string | null;
  previewEndsAt?: string | null;
  /** Buyer's premium in basis points (2500 = 25%). */
  buyerPremiumBps?: number;
  taxRateBps?: number;
  taxBase?: "NONE" | "PREMIUM" | "HAMMER_AND_PREMIUM";
  terms?: string | null;
  shippingInfo?: string | null;
  collectionInfo?: string | null;
  /** House-provided business contact for this sale. */
  contactInfo?: string | null;
  registrationRequired?: boolean;
  registrationNotes?: string | null;
  registrationClosesAt?: string | null;
}

export interface AuctionRefDto {
  slug: string;
  title: string;
  status: PublicAuctionStatus;
  format: AuctionFormat;
  startsAt: string;
  timezone: string;
  /** Phase 04.6 display phase (see AuctionSummaryDto.phase). */
  phase?: AuctionPhase;
}

export interface CategoryRefDto {
  slug: string;
  name: { he: string; en: string };
}

export interface LotSummaryDto {
  /** Lot number as printed in the catalogue, e.g. "24" or "24A". Unique within its auction. */
  lotNumber: string;
  title: string;
  status: LotStatus;
  house: HouseRefDto;
  auction: AuctionRefDto;
  category: CategoryRefDto | null;
  /** Opening price set by the house. This is NOT a bid. */
  startingPrice: MoneyDto;
  estimateLow: MoneyDto | null;
  estimateHigh: MoneyDto | null;
  /** Price the source published for a sold historical lot. Null when unsold or not published. */
  soldPrice?: MoneyDto | null;
  primaryImage: ImageDto | null;
  /**
   * Phase 04.6: authoritative result once the lot is decided (or the sale ended), else null.
   * `price` is the hammer price unless `priceBasis` says otherwise; null when not published.
   */
  result?: LotResultDto | null;
  /** Current accepted price while the sale accepts bids (engine state), else null. */
  currentBid?: MoneyDto | null;
  /** Accepted bid count while bidding is active (public information), else null. */
  bidCount?: number | null;
}

export const LOT_RESULT_STATES = ["SOLD", "UNSOLD", "WITHDRAWN", "UNKNOWN"] as const;
export type LotResultState = (typeof LOT_RESULT_STATES)[number];

export interface LotResultDto {
  state: LotResultState;
  price: MoneyDto | null;
  /** HAMMER unless the source says the price includes the buyer's premium. */
  priceBasis: "HAMMER" | "HAMMER_PLUS_PREMIUM" | "UNSPECIFIED" | null;
}

export interface LotDetailDto extends LotSummaryDto {
  description: string | null;
  /* Package 02 additions (optional for compatibility). */
  subtitle?: string | null;
  conditionReport?: string | null;
  provenance?: string | null;
  tags?: string[];
  images: ImageDto[];
  /** Neighbouring public lots in catalogue order, for prev/next navigation. */
  previousLotNumber: string | null;
  nextLotNumber: string | null;
}

export interface HealthDto {
  status: "ok";
}

export interface ReadinessDto {
  status: "ready" | "not_ready";
  checks: { database: "up" | "down" };
}
