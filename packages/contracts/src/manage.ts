/**
 * PRIVATE contracts — authenticated account, auction-house workspace and platform admin.
 * These DTOs may contain confidential fields (reserve, internal notes) and must only ever be
 * returned by permission-checked endpoints. Public endpoints use the DTOs in index.ts.
 */
import type { AuctionFormat, CategoryRefDto, ImageDto, LotStatus, MoneyDto } from "./index.js";
import type { HouseRole, Permission } from "./permissions.js";
import type { PlatformPermission } from "./settings.js";

export const AUCTION_PUBLICATION_STATUSES = ["DRAFT", "SCHEDULED", "PUBLISHED", "CANCELLED", "ARCHIVED"] as const;
export type AuctionPublicationStatus = (typeof AUCTION_PUBLICATION_STATUSES)[number];

/** Auction execution states (docs/AUCTION_STATE_MACHINE.md). UPCOMING = pending, CLOSED = completed. */
export const AUCTION_RUN_STATES = ["UPCOMING", "PRE_BIDDING", "OPEN", "PAUSED", "CLOSED", "CANCELLED"] as const;
export type AuctionRunState = (typeof AUCTION_RUN_STATES)[number];

export const TAX_BASES = ["NONE", "PREMIUM", "HAMMER_AND_PREMIUM"] as const;
export type TaxBase = (typeof TAX_BASES)[number];

export const REGISTRATION_STATUSES = ["PENDING", "INFO_REQUESTED", "APPROVED", "DECLINED", "SUSPENDED", "REVOKED", "WITHDRAWN"] as const;
export type RegistrationStatus = (typeof REGISTRATION_STATUSES)[number];

export const MEMBERSHIP_STATUSES = ["ACTIVE", "SUSPENDED", "REMOVED"] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

/** Supported auction currencies (ISO 4217, two minor digits). Extend deliberately. */
export const SUPPORTED_CURRENCIES = ["ILS", "USD", "EUR", "GBP"] as const;
export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];

export const MEDIA_LIMITS = {
  maxImageBytes: 25 * 1024 * 1024,
  acceptedImageTypes: ["image/jpeg", "image/png", "image/webp"],
  maxZipBytes: 500 * 1024 * 1024,
  maxZipEntries: 3000,
  maxZipUncompressedBytes: 2 * 1024 * 1024 * 1024,
  maxImagesPerLot: 30,
} as const;

export const IMPORT_LIMITS = {
  maxFileBytes: 15 * 1024 * 1024,
  maxRows: 5000,
} as const;

/* ------------------------------------------------------------------ */
/* Account                                                             */
/* ------------------------------------------------------------------ */

export interface MembershipSummaryDto {
  house: { slug: string; name: string; status: "ACTIVE" | "SUSPENDED" };
  role: HouseRole;
  permissions: Permission[];
}

export interface MeDto {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  platformRole: "USER" | "SUPER_ADMIN";
  /** Phase 04.5: platform administration permissions (empty for ordinary users). */
  platformPermissions: PlatformPermission[];
  preferredLocale: string | null;
  createdAt: string;
  memberships: MembershipSummaryDto[];
  /** Phase 04.7: TOTP two-factor authentication is active on the account. */
  twoFactorEnabled?: boolean;
  /** Phase 04.7: this account must enrol in two-factor authentication before using management. */
  mfaRequired?: boolean;
}

export interface MyRegistrationDto {
  id: string;
  status: RegistrationStatus;
  auction: { slug: string; title: string; startsAt: string; timezone: string; currency: string };
  house: { slug: string; name: string };
  biddingLimit: MoneyDto | null;
  buyerMessage: string | null;
  staffMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Phase 03 interface: what the bidding service will ask before accepting a bid. */
export interface ParticipationEligibilityDto {
  eligible: boolean;
  status: RegistrationStatus | "NOT_REGISTERED" | "NOT_REQUIRED";
  biddingLimit: MoneyDto | null;
}

/* ------------------------------------------------------------------ */
/* Workspace: auctions                                                 */
/* ------------------------------------------------------------------ */

export interface IncrementRuleDto {
  /** Inclusive lower bound of the price band, minor units. */
  fromMinor: string;
  incrementMinor: string;
}

export interface ManageAuctionSummaryDto {
  id: string;
  slug: string;
  auctionNumber: string | null;
  title: string;
  format: AuctionFormat;
  publicationStatus: AuctionPublicationStatus;
  runState: AuctionRunState;
  startsAt: string;
  endsAt: string | null;
  publishAt: string | null;
  timezone: string;
  currency: string;
  lotCount: number;
  publishedLotCount: number;
  pendingRegistrations: number;
  coverImage: ImageDto | null;
  updatedAt: string;
}

export interface ManageAuctionDto extends ManageAuctionSummaryDto {
  subtitle: string | null;
  description: string | null;
  coverAssetId: string | null;
  location: string | null;
  previewStartsAt: string | null;
  previewEndsAt: string | null;
  buyerPremiumBps: number;
  taxRateBps: number;
  taxBase: TaxBase;
  feeVersion: number;
  terms: string | null;
  shippingInfo: string | null;
  collectionInfo: string | null;
  contactInfo: string | null;
  registrationRequired: boolean;
  registrationNotes: string | null;
  registrationClosesAt: string | null;
  biddingRules: IncrementRuleDto[];
  publishedAt: string | null;
  createdAt: string;
}

/** Create/update payload. Dates are ISO-8601 with offset; money is minor-unit strings. */
export interface AuctionInput {
  slug?: string;
  auctionNumber?: string | null;
  title: string;
  subtitle?: string | null;
  description?: string | null;
  coverAssetId?: string | null;
  format: AuctionFormat;
  currency: string;
  timezone: string;
  startsAt: string;
  endsAt?: string | null;
  previewStartsAt?: string | null;
  previewEndsAt?: string | null;
  location?: string | null;
  buyerPremiumBps?: number;
  taxRateBps?: number;
  taxBase?: TaxBase;
  terms?: string | null;
  shippingInfo?: string | null;
  collectionInfo?: string | null;
  contactInfo?: string | null;
  registrationRequired?: boolean;
  registrationNotes?: string | null;
  registrationClosesAt?: string | null;
  biddingRules?: IncrementRuleDto[];
}

export interface PublicationIssueDto {
  severity: "error" | "warning";
  code: string;
  /** Lot number the issue refers to, if any. */
  lotNumber?: string;
  field?: string;
}

export interface PublicationCheckDto {
  canPublish: boolean;
  issues: PublicationIssueDto[];
  draftLotCount: number;
  publishableLotCount: number;
}

export interface PublicationEventDto {
  fromStatus: AuctionPublicationStatus;
  toStatus: AuctionPublicationStatus;
  actor: { name: string; email: string } | null;
  lotCount: number | null;
  note: string | null;
  occurredAt: string;
}

/* ------------------------------------------------------------------ */
/* Workspace: lots                                                     */
/* ------------------------------------------------------------------ */

export interface ManageLotImageDto extends ImageDto {
  id: string;
  assetId: string | null;
  position: number;
  thumbnailUrl: string | null;
}

export interface ManageLotDto {
  id: string;
  lotNumber: string;
  sortOrder: number;
  title: string;
  subtitle: string | null;
  description: string | null;
  conditionReport: string | null;
  provenance: string | null;
  tags: string[];
  category: CategoryRefDto | null;
  startingPrice: MoneyDto;
  estimateLow: MoneyDto | null;
  estimateHigh: MoneyDto | null;
  /** CONFIDENTIAL. */
  reservePrice: MoneyDto | null;
  /** CONFIDENTIAL. */
  internalNotes: string | null;
  externalRef: string | null;
  status: LotStatus;
  publicationStatus: "DRAFT" | "PUBLISHED";
  images: ManageLotImageDto[];
  createdAt: string;
  updatedAt: string;
}

export interface LotInput {
  lotNumber: string;
  title: string;
  subtitle?: string | null;
  description?: string | null;
  conditionReport?: string | null;
  provenance?: string | null;
  tags?: string[];
  categorySlug?: string | null;
  startingPriceMinor: string;
  estimateLowMinor?: string | null;
  estimateHighMinor?: string | null;
  reservePriceMinor?: string | null;
  internalNotes?: string | null;
  externalRef?: string | null;
}

export type LotPatch = Partial<LotInput> & { publicationStatus?: "DRAFT" | "PUBLISHED"; status?: "QUEUED" | "WITHDRAWN" };

export interface BulkLotOperation {
  lotIds: string[];
  action: "set_category" | "publish" | "unpublish" | "delete" | "withdraw";
  categorySlug?: string | null;
}

export interface BulkResultDto {
  updated: number;
  skipped: { lotId: string; reason: string }[];
}

/* ------------------------------------------------------------------ */
/* Media                                                               */
/* ------------------------------------------------------------------ */

export interface MediaAssetDto {
  id: string;
  status: "PENDING" | "READY" | "REJECTED" | "DELETED";
  originalFilename: string;
  contentType: string;
  byteSize: number;
  width: number | null;
  height: number | null;
  thumbnailUrl: string | null;
  displayUrl: string | null;
  rejectReason: string | null;
  /** Lots currently using this asset (lot numbers within the given auction context). */
  usedBy: { auctionSlug: string; lotNumber: string }[];
  /** Lot number suggested from the filename (e.g. "24A_2.jpg" → "24A"). */
  suggestedLotNumber: string | null;
  createdAt: string;
}

export interface UploadSlotDto {
  asset: MediaAssetDto;
  upload: { method: "PUT"; url: string; headers: Record<string, string>; expiresAt: string };
}

export interface MatchResultDto {
  matched: { assetId: string; lotNumber: string; position: number }[];
  unmatched: { assetId: string; filename: string; reason: string }[];
}

/* ------------------------------------------------------------------ */
/* Import                                                              */
/* ------------------------------------------------------------------ */

export const IMPORT_FIELDS = [
  "lotNumber",
  "title",
  "subtitle",
  "description",
  "category",
  "startingPrice",
  "estimateLow",
  "estimateHigh",
  "reservePrice",
  "currency",
  "conditionReport",
  "provenance",
  "tags",
  "externalRef",
  "internalNotes",
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];
export const REQUIRED_IMPORT_FIELDS: readonly ImportField[] = ["lotNumber", "title", "startingPrice"];

export type ImportMapping = Partial<Record<ImportField, number | null>>;

export interface ImportOptions {
  /** What to do when a row's lot number already exists in the auction. Never silent. */
  onDuplicate: "skip" | "update_drafts";
}

export interface ImportUploadDto {
  importId: string;
  filename: string;
  format: "xlsx" | "csv";
  headerRowIndex: number;
  headers: string[];
  suggestedMapping: ImportMapping;
  sampleRows: string[][];
  rowCount: number;
  /** A previous import of the identical file into this auction. */
  repeatOf: { importId: string; committedAt: string | null } | null;
}

export interface ImportRowIssueDto {
  /** 1-based spreadsheet row number. */
  row: number;
  field: ImportField | null;
  code: string;
  value?: string;
}

export interface ImportPreviewDto {
  importId: string;
  totalRows: number;
  emptyRows: number;
  validRows: number;
  invalidRows: number;
  newLots: number;
  duplicates: number;
  willUpdate: number;
  willSkip: number;
  issues: ImportRowIssueDto[];
  preview: { row: number; lotNumber: string; title: string; startingPrice: MoneyDto | null; action: "create" | "update" | "skip" | "error" }[];
}

export interface ImportSummaryDto {
  importId: string;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  issues: ImportRowIssueDto[];
}

/* ------------------------------------------------------------------ */
/* Bidder registrations (house side)                                   */
/* ------------------------------------------------------------------ */

export interface RegistrationDto {
  id: string;
  status: RegistrationStatus;
  bidder: { id: string; name: string; email: string; emailVerified: boolean };
  auction: { slug: string; title: string; currency: string };
  biddingLimit: MoneyDto | null;
  /** Package 03: maximum commitment on any single lot (null = no per-lot limit). */
  perLotLimit?: MoneyDto | null;
  buyerMessage: string | null;
  staffMessage: string | null;
  internalNote: string | null;
  decidedBy: { name: string } | null;
  decidedAt: string | null;
  createdAt: string;
  history: { fromStatus: RegistrationStatus | null; toStatus: RegistrationStatus; actorName: string | null; note: string | null; biddingLimit: MoneyDto | null; occurredAt: string }[];
}

export type RegistrationDecision =
  | { action: "approve"; biddingLimitMinor?: string | null; perLotLimitMinor?: string | null; internalNote?: string | null }
  | { action: "decline"; staffMessage?: string | null; internalNote?: string | null }
  | { action: "request_info"; staffMessage: string; internalNote?: string | null }
  | { action: "set_limit"; biddingLimitMinor?: string | null; perLotLimitMinor?: string | null }
  | { action: "suspend"; staffMessage?: string | null; internalNote?: string | null }
  | { action: "revoke"; staffMessage?: string | null; internalNote?: string | null }
  | { action: "reinstate" };

/* ------------------------------------------------------------------ */
/* Team                                                                */
/* ------------------------------------------------------------------ */

export interface MemberDto {
  id: string;
  user: { id: string; name: string; email: string };
  role: HouseRole;
  status: MembershipStatus;
  createdAt: string;
  isSelf: boolean;
}

export interface InvitationDto {
  id: string;
  email: string;
  role: HouseRole;
  status: "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";
  expiresAt: string;
  createdAt: string;
}

export interface InvitationPreviewDto {
  house: { name: string; slug: string };
  role: HouseRole;
  email: string;
  status: "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";
  expiresAt: string;
}

/* ------------------------------------------------------------------ */
/* Dashboard, audit, admin                                             */
/* ------------------------------------------------------------------ */

export interface AuditEventDto {
  id: string;
  occurredAt: string;
  action: string;
  targetType: string;
  targetId: string | null;
  actor: { name: string; email: string } | null;
  house: { slug: string; name: string } | null;
  metadata: Record<string, unknown> | null;
}

export interface HouseDashboardDto {
  house: { slug: string; name: string; status: "ACTIVE" | "SUSPENDED"; publicationStatus: "DRAFT" | "PUBLISHED" };
  role: HouseRole;
  permissions: Permission[];
  counts: {
    upcomingAuctions: number;
    draftAuctions: number;
    publishedAuctions: number;
    scheduledAuctions: number;
    totalLots: number;
    pendingRegistrations: number;
  };
  upcoming: ManageAuctionSummaryDto[];
  tasks: { auctionSlug: string; auctionTitle: string; code: string; count: number }[];
  recentActivity: AuditEventDto[];
}

export interface ManageHouseDto {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  city: string | null;
  countryCode: string | null;
  timezone: string;
  websiteUrl: string | null;
  defaultCurrency: string;
  publicationStatus: "DRAFT" | "PUBLISHED";
  status: "ACTIVE" | "SUSPENDED";
  /* Phase 04.5 profile additions. */
  logo: { assetId: string; url: string } | null;
  cover: { assetId: string; url: string } | null;
  addressLine: string | null;
  postalCode: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  /** Imported historical business profile (never an operational seller). */
  isHistorical: boolean;
}

export interface AdminHouseDto extends ManageHouseDto {
  suspendedAt: string | null;
  suspendedReason: string | null;
  memberCount: number;
  auctionCounts: Record<AuctionPublicationStatus, number>;
  pendingInvitations: number;
  /** Active OWNER memberships. */
  ownerCount: number;
  createdAt: string;
}

export interface HouseInput {
  slug?: string;
  name: string;
  description?: string | null;
  city?: string | null;
  countryCode?: string | null;
  timezone: string;
  websiteUrl?: string | null;
  defaultCurrency?: string;
  publicationStatus?: "DRAFT" | "PUBLISHED";
}

export interface CapturedEmailDto {
  id: string;
  to: string;
  template: string;
  subject: string;
  bodyText: string | null;
  createdAt: string;
}
