/**
 * Phase 04.5 — platform administration and house reporting contracts.
 *
 * Money is always grouped by currency (amounts in different currencies are never added) and
 * imported historical results are always reported separately from FIND operational results.
 */
import type { AuctionFormat, AuctionSummaryDto, MoneyDto } from "./index.js";
import type { AuctionPublicationStatus, AuctionRunState, AuditEventDto, MembershipStatus, RegistrationStatus } from "./manage.js";
import type { HouseRole } from "./permissions.js";
import type { PlatformPermission, PlatformRole } from "./settings.js";

/* ------------------------------------------------------------------ */
/* Overview dashboard                                                  */
/* ------------------------------------------------------------------ */

export interface AdminOverviewDto {
  generatedAt: string;
  houses: {
    /** Operational FIND houses (not imported historical profiles). */
    total: number;
    active: number;
    suspended: number;
    published: number;
    withoutOwner: number;
    /** Imported historical business profiles (never operational sellers). */
    historicalProfiles: number;
  };
  users: { registered: number; verified: number; suspended: number; deactivated: number; superAdmins: number };
  auctions: {
    /** Operational auctions only (historical imports and simulator sandboxes excluded). */
    upcoming: number;
    active: number;
    completed: number;
    cancelled: number;
    drafts: number;
    historicalImported: number;
  };
  lots: { publishedOperational: number; historicalImported: number };
  /** FIND operational awards (engine), grouped by currency. Not revenue: no settlement exists yet. */
  operationalSales: { currency: string; awards: number; hammerTotal: MoneyDto }[];
  /** Imported historical results as published by the source, grouped by currency. Never FIND revenue. */
  historicalSales: { currency: string; soldLots: number; soldTotal: MoneyDto }[];
  pendingTasks: { code: AdminTaskCode; count: number }[];
  engine: { outboxPending: number; outboxFailed: number; oldestPendingAgeMs: number | null; realtimeListenerConnected: boolean; unexpectedFailures: number };
  /** Phase 04 production live sessions (rehearsals and simulations excluded), measured from the database. */
  liveSessions: { available: true; preparing: number; ready: number; live: number; paused: number; completed: number; broadcastsLive: number; mediaProvider: "livekit" | "disabled" };
  recentActivity: AuditEventDto[];
}

export type AdminTaskCode = "HOUSES_WITHOUT_OWNER" | "PENDING_OWNER_INVITATIONS" | "OUTBOX_FAILED" | "HISTORICAL_IMPORT_FAILED" | "PENDING_REGISTRATIONS_OVER_48H" | "SUSPENDED_HOUSES";

/* ------------------------------------------------------------------ */
/* Houses                                                              */
/* ------------------------------------------------------------------ */

export type AdminHouseKind = "OPERATIONAL" | "HISTORICAL";

export interface AdminHouseListQuery {
  q?: string;
  status?: "ACTIVE" | "SUSPENDED";
  kind?: AdminHouseKind;
  page?: number;
  pageSize?: number;
}

/* ------------------------------------------------------------------ */
/* Users                                                               */
/* ------------------------------------------------------------------ */

export const ADMIN_USER_STATUSES = ["ACTIVE", "SUSPENDED", "DEACTIVATED"] as const;
export type AdminUserStatus = (typeof ADMIN_USER_STATUSES)[number];

export interface AdminUserSummaryDto {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  status: AdminUserStatus;
  platformRole: PlatformRole;
  membershipCount: number;
  createdAt: string;
}

export interface AdminUserDetailDto extends AdminUserSummaryDto {
  suspendedAt: string | null;
  suspendedReason: string | null;
  deactivatedAt: string | null;
  preferredLocale: string | null;
  /** Count only — session tokens, IP addresses and user agents are never exposed. */
  activeSessions: number;
  lastSignInAt: string | null;
  memberships: { house: { slug: string; name: string }; role: HouseRole; status: MembershipStatus; createdAt: string }[];
  registrations: { house: { slug: string; name: string }; auction: { slug: string; title: string }; status: RegistrationStatus; createdAt: string }[];
  isSelf: boolean;
}

export interface AdminUserSecurityInput {
  /** Re-authentication: the acting administrator's current password. */
  password: string;
  reason: string;
}

/* ------------------------------------------------------------------ */
/* Auctions (platform-wide read model)                                 */
/* ------------------------------------------------------------------ */

export interface AdminAuctionRowDto {
  slug: string;
  title: string;
  house: { slug: string; name: string };
  format: AuctionFormat;
  publicationStatus: AuctionPublicationStatus;
  runState: AuctionRunState;
  startsAt: string;
  timezone: string;
  currency: string;
  lotCount: number;
  isHistorical: boolean;
  engineInitialised: boolean;
}

/* ------------------------------------------------------------------ */
/* Categories                                                          */
/* ------------------------------------------------------------------ */

export interface AdminCategoryDto {
  id: string;
  slug: string;
  name: { he: string; en: string };
  parentId: string | null;
  sortOrder: number;
  isActive: boolean;
  isFeatured: boolean;
  image: { assetId: string; url: string } | null;
  lotCount: { operational: number; historical: number };
  childCount: number;
  updatedAt: string;
}

export interface CategoryInput {
  slug: string;
  nameHe: string;
  nameEn: string;
  parentId?: string | null;
  sortOrder?: number;
  isActive?: boolean;
  isFeatured?: boolean;
  imageAssetId?: string | null;
}

export interface CategoryReassignInput {
  targetCategoryId: string;
  reason: string;
}

/* ------------------------------------------------------------------ */
/* Pricing (platform commission charged to houses — NOT the buyer's premium) */
/* ------------------------------------------------------------------ */

export const COMMISSION_BASES = ["HAMMER", "HAMMER_PLUS_PREMIUM"] as const;
export type CommissionBasis = (typeof COMMISSION_BASES)[number];

export interface CommissionAgreementDto {
  id: string;
  /** null = platform default agreement. */
  house: { slug: string; name: string } | null;
  version: number;
  /** Basis points (1250 = 12.50%). */
  rateBps: number;
  basis: CommissionBasis;
  /** Required when a minimum or fixed fee is set; those apply only to sales in this currency. */
  currency: string | null;
  minimumFee: MoneyDto | null;
  fixedFee: MoneyDto | null;
  effectiveFrom: string;
  reason: string;
  createdBy: { name: string } | null;
  createdAt: string;
  /** Whether this version is the one in force now for its scope. */
  current: boolean;
}

export interface CommissionAgreementInput {
  rateBps: number;
  basis: CommissionBasis;
  currency?: string | null;
  minimumFeeMinor?: string | null;
  fixedFeeMinor?: string | null;
  effectiveFrom: string;
  reason: string;
}

export interface EffectiveCommissionDto {
  /** "HOUSE" agreement, "PLATFORM" default, or "NONE" (no rate configured — nothing is assumed). */
  source: "HOUSE" | "PLATFORM" | "NONE";
  agreement: CommissionAgreementDto | null;
}

/* ------------------------------------------------------------------ */
/* Website content                                                     */
/* ------------------------------------------------------------------ */

export const FEATURED_KINDS = ["AUCTION", "HOUSE"] as const;
export type FeaturedKind = (typeof FEATURED_KINDS)[number];

export interface FeaturedItemDto {
  id: string;
  kind: FeaturedKind;
  target: { houseSlug: string; houseName: string; auctionSlug: string | null; auctionTitle: string | null };
  position: number;
  startsAt: string | null;
  endsAt: string | null;
  isVisible: boolean;
  /** Visible, inside its schedule AND its target is publicly visible. */
  liveNow: boolean;
  version: number;
}

export interface FeaturedItemInput {
  kind: FeaturedKind;
  houseSlug: string;
  auctionSlug?: string | null;
  position?: number;
  startsAt?: string | null;
  endsAt?: string | null;
  isVisible?: boolean;
}

export interface ContentBlockDto {
  id: string;
  slot: "HOME_HERO";
  eyebrow: { he: string | null; en: string | null };
  title: { he: string; en: string };
  body: { he: string | null; en: string | null };
  position: number;
  startsAt: string | null;
  endsAt: string | null;
  isVisible: boolean;
  liveNow: boolean;
  version: number;
  updatedAt: string;
}

export interface ContentBlockInput {
  eyebrowHe?: string | null;
  eyebrowEn?: string | null;
  titleHe: string;
  titleEn: string;
  bodyHe?: string | null;
  bodyEn?: string | null;
  position?: number;
  startsAt?: string | null;
  endsAt?: string | null;
  isVisible?: boolean;
  expectedVersion?: number;
}

/** Public homepage content (only visible, in-schedule, publicly visible targets). */
export interface PublicHomeContentDto {
  hero: { eyebrow: string | null; title: string; body: string | null } | null;
  featuredAuctions: AuctionSummaryDto[];
  featuredHouseSlugs: string[];
  featuredCategorySlugs: string[];
}

/* ------------------------------------------------------------------ */
/* Platform assets (logo, favicon, category images)                    */
/* ------------------------------------------------------------------ */

export const PLATFORM_ASSET_PURPOSES = ["LOGO", "FAVICON", "CATEGORY_IMAGE"] as const;
export type PlatformAssetPurpose = (typeof PLATFORM_ASSET_PURPOSES)[number];

export interface PlatformAssetDto {
  id: string;
  purpose: PlatformAssetPurpose;
  url: string;
  thumbnailUrl: string;
  width: number;
  height: number;
  originalFilename: string;
  createdAt: string;
}

/* ------------------------------------------------------------------ */
/* System health and integrations (safe metadata only, never secrets)  */
/* ------------------------------------------------------------------ */

export type ComponentStatus = "UP" | "DEGRADED" | "DOWN" | "DISABLED" | "NOT_CONFIGURED" | "NOT_AVAILABLE";

export interface IntegrationDto {
  id: "database" | "storage" | "email" | "streaming" | "realtime" | "jobs" | "outbox";
  status: ComponentStatus;
  configured: boolean;
  /** Safe, non-secret facts (driver names, flags, counts). Never URLs with credentials, keys or tokens. */
  details: { label: string; value: string }[];
  testable: boolean;
  /** Where the configuration lives: environment variables of the deployment, never this UI. */
  configuredVia: string[];
}

export interface IntegrationTestResultDto {
  id: IntegrationDto["id"];
  ok: boolean;
  latencyMs: number;
  code: string;
  testedAt: string;
}

export interface SystemHealthDto {
  generatedAt: string;
  instance: { startedAt: string; uptimeSeconds: number; nodeEnv: string };
  database: { status: ComponentStatus; latencyMs: number | null };
  engine: {
    status: ComponentStatus;
    metrics: Record<string, unknown>;
    unexpectedFailures: number;
  };
  realtime: { status: ComponentStatus; enabled: boolean; listenerConnected: boolean };
  outbox: { status: ComponentStatus; enabled: boolean; pending: number; failed: number; leased: number; oldestPendingAgeMs: number | null };
  jobs: { status: ComponentStatus; enabled: boolean; intervalMs: number; lastTickAt: string | null; lastSuccessAt: string | null; lastError: string | null };
  email: { status: ComponentStatus; transport: string; last24h: { sent: number; captured: number; failed: number; queued: number } };
  /** Running live sessions (all kinds) and the live notification listener of this instance. */
  liveSessions: { status: ComponentStatus; live: number; paused: number; listenerConnected: boolean };
  /** Media provider configuration (never secrets) and persisted broadcast states. */
  broadcast: { status: ComponentStatus; provider: "livekit" | "disabled"; active: number; live: number; reconnecting: number };
}

/* ------------------------------------------------------------------ */
/* Security overview                                                   */
/* ------------------------------------------------------------------ */

export interface SecurityOverviewDto {
  superAdmins: { id: string; name: string; email: string; createdAt: string }[];
  last24h: { signIns: number; failedSignIns: number; lockouts: number; passwordResets: number };
  activeSessions: number;
  suspendedUsers: number;
  /** Deployment-time policies (code/environment), shown read-only. */
  policies: { label: string; value: string }[];
}

/* ------------------------------------------------------------------ */
/* House reporting                                                     */
/* ------------------------------------------------------------------ */

export interface HouseReportDto {
  generatedAt: string;
  auctions: { total: number; byPublication: Record<AuctionPublicationStatus, number>; byRunState: Record<AuctionRunState, number>; historical: number };
  lots: { total: number; published: number; sold: number; unsold: number; withdrawn: number; open: number };
  /** Operational awards (engine), by currency. Amounts of different currencies are never added. */
  hammerTotals: { currency: string; awards: number; total: MoneyDto }[];
  registrations: { total: number; approved: number; pending: number; declined: number; distinctApprovedBidders: number };
  /** Imported historical results (as published by the source), by currency. Separate from FIND results. */
  historical: { auctions: number; soldLots: number; totals: { currency: string; soldLots: number; total: MoneyDto }[] };
}

export interface HouseResultRowDto {
  auction: { slug: string; title: string; currency: string };
  lotNumber: string;
  lotTitle: string;
  hammer: MoneyDto;
  winner: { name: string } | null;
  status: string;
  closedAt: string;
}

export interface HistoricalResultRowDto {
  auction: { slug: string; title: string };
  lotNumber: string;
  lotTitle: string;
  soldPrice: MoneyDto | null;
  resultStatus: string | null;
  soldAt: string | null;
}

export interface LiveAuctionRowDto {
  slug: string;
  title: string;
  house: { slug: string; name: string };
  format: AuctionFormat;
  runState: AuctionRunState;
  startsAt: string;
  timezone: string;
  openLots: number;
  soldLots: number;
  totalLots: number;
  lastEventAt: string | null;
}

/** Extra fields of the house profile managed in Phase 04.5. */
export interface HouseProfileExtraDto {
  logo: { assetId: string; url: string } | null;
  cover: { assetId: string; url: string } | null;
  addressLine: string | null;
  postalCode: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  isHistorical: boolean;
}

export type { PlatformPermission, PlatformRole };

/* ------------------------------------------------------------------ */
/* Phase 04.6 � broadcast service administration                       */
/* ------------------------------------------------------------------ */

export interface AdminBroadcastRowDto {
  id: string;
  house: { slug: string; name: string };
  auction: { slug: string; title: string };
  status: string;
  publisherMode: "BROWSER" | "INGRESS";
  startedAt: string | null;
  endedAt: string | null;
  /** Seconds between start and end (or now); null when never live. */
  durationSeconds: number | null;
  /** Last measured provider viewer count (? 60 s old); null when not measured. */
  viewers: number | null;
  /** RECONNECTING / OFFLINE transitions recorded for this broadcast session. */
  interruptions: number;
}

export interface AdminBroadcastUsageDto {
  house: { slug: string; name: string };
  /** Measured, from provider samples in the window. */
  broadcastMinutes: number;
  viewerMinutes: number;
  peakViewers: number;
  broadcasts: number;
}

export interface AdminBroadcastsDto {
  provider: "livekit" | "disabled";
  configured: boolean;
  /** Configuration state only � never values. */
  config: { url: boolean; publicUrl: boolean; apiKey: boolean; apiSecret: boolean; ingressEnabled: boolean; recordingEnabled: boolean; roomPrefix: string };
  connection: { ok: boolean; code: string } | null;
  active: AdminBroadcastRowDto[];
  history: AdminBroadcastRowDto[];
  /** Last 30 days. */
  usage: AdminBroadcastUsageDto[];
  usageWindowDays: number;
}
