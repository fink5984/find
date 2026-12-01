/**
 * Centralised, typed settings registry (Phase 04.5).
 *
 * Every runtime-editable business setting is declared here, once, with its type, default,
 * validation, scope, who may change it and when a change takes effect. There is no free-form
 * key/value editor: the API refuses any key that is not in this registry, and infrastructure
 * configuration (DATABASE_URL, AUTH_SECRET, SMTP, object storage, …) is NOT a setting at all —
 * it stays in environment variables (see docs/SETTINGS_ARCHITECTURE.md).
 *
 * Inheritance: platform defaults → house defaults → auction settings.
 *  - A HOUSE setting with `inheritsFrom` takes the effective value of that PLATFORM setting until
 *    the house stores its own value ("reset" deletes the house value again).
 *  - `constraint` expresses a platform restriction a house value can never exceed.
 *  - House defaults initialise NEW auctions only. Existing auctions keep their own values and an
 *    auction's bidding rules are immutable, versioned AuctionRuleVersion rows (package 03), so no
 *    setting change ever rewrites an existing, locked or completed auction.
 */
import { SUPPORTED_CURRENCIES } from "./manage.js";
import type { Permission } from "./permissions.js";

/* ------------------------------------------------------------------ */
/* Platform-level permissions                                          */
/* ------------------------------------------------------------------ */

export const PLATFORM_ROLES = ["USER", "SUPER_ADMIN"] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

/**
 * Platform administration permissions. Enforced server-side by PlatformPermissionGuard on every
 * /admin endpoint. Today only SUPER_ADMIN holds them (all of them); the split exists so that
 * narrower platform roles can be introduced later without touching every endpoint.
 */
export const PLATFORM_PERMISSIONS = [
  "platform.view", // overview dashboard, read-only lists
  "platform.settings", // platform-wide business settings
  "platform.pricing", // platform commission agreements
  "platform.houses", // create / edit / suspend houses, owner invitations, house limits
  "platform.users", // user directory
  "platform.users.security", // suspend / reactivate / revoke sessions / platform role (re-auth)
  "platform.categories", // category taxonomy
  "platform.content", // homepage content and featured items
  "platform.audit", // platform audit log
  "platform.system", // integrations, system health, connection tests
] as const;
export type PlatformPermission = (typeof PLATFORM_PERMISSIONS)[number];

export const PLATFORM_ROLE_PERMISSIONS: Record<PlatformRole, readonly PlatformPermission[]> = {
  USER: [],
  SUPER_ADMIN: PLATFORM_PERMISSIONS,
};

export function hasPlatformPermission(role: PlatformRole, permission: PlatformPermission): boolean {
  return PLATFORM_ROLE_PERMISSIONS[role].includes(permission);
}

/* ------------------------------------------------------------------ */
/* Setting types                                                       */
/* ------------------------------------------------------------------ */

export const LOCALE_CODES = ["he", "en"] as const;
export type LocaleCode = (typeof LOCALE_CODES)[number];

export type SettingType =
  | { kind: "boolean" }
  | { kind: "int"; min: number; max: number; nullable?: boolean; unit?: "bps" | "count" | "items" }
  | { kind: "enum"; values: readonly string[] }
  | { kind: "enumList"; values: readonly string[]; minItems: number }
  | { kind: "text"; minLength?: number; maxLength: number; nullable?: boolean; format?: "email" | "phone" | "urlOrPath" | "timezone" | "multiline" }
  | { kind: "ref"; ref: "incrementSchedule" | "platformAsset" }
  /** Money in minor units with its own currency: only applied to auctions in that currency. */
  | { kind: "money" };

export interface MoneySettingValue {
  amountMinor: string;
  currency: string;
}

export type SettingValue = boolean | number | string | string[] | MoneySettingValue | null;

export type SettingScope = "PLATFORM" | "HOUSE";

export const SETTING_GROUPS = [
  // platform
  "general",
  "localisation",
  "access",
  "legal",
  "auctionPolicy",
  "biddingPolicy",
  "notificationPolicy",
  "houseLimits",
  // house
  "auctionDefaults",
  "biddingDefaults",
  "bidderDefaults",
  "notifications",
  "liveDefaults",
  "limits",
] as const;
export type SettingGroup = (typeof SETTING_GROUPS)[number];

/** When a saved change takes effect. Nothing in the registry needs a restart. */
export type SettingApplication =
  /** Next request (API caches settings for at most SETTINGS_CACHE_SECONDS per instance). */
  | "IMMEDIATE"
  /** Only auctions created (or engine-initialised) after the change. */
  | "NEW_AUCTIONS"
  /** Only houses created after the change. */
  | "NEW_HOUSES";

export type SettingConstraint =
  /** Numeric value must be ≤ the effective value of `key`. */
  | { kind: "max"; key: string }
  /** `values` are only allowed while the boolean `key` is true. */
  | { kind: "allowedIf"; key: string; values: readonly (string | boolean)[] }
  /** Non-null value only allowed while the boolean `key` is true. */
  | { kind: "nonNullIf"; key: string }
  /** Value (or each list item) must be a member of the list setting `key`. */
  | { kind: "memberOf"; key: string }
  /** List must contain the effective value of `key`. */
  | { kind: "contains"; key: string };

export interface SettingDefinition {
  key: string;
  scope: SettingScope;
  group: SettingGroup;
  type: SettingType;
  /** Code default (used when nothing is stored and nothing is inherited). */
  default: SettingValue;
  /** HOUSE scope: inherits the effective value of this PLATFORM key until overridden. */
  inheritsFrom?: string;
  /** PLATFORM: always SUPER_ADMIN via a platform permission. HOUSE: house permission, or platform-controlled. */
  edit: { by: "PLATFORM"; permission: PlatformPermission } | { by: "HOUSE"; permission: Permission };
  application: SettingApplication;
  /** Always false today — infrastructure (restart-requiring) configuration is not a setting. */
  restartRequired: false;
  constraints?: readonly SettingConstraint[];
  /** "VALUES": previous/new values are written to the audit trail. "REDACTED": only the fact. */
  audit: "VALUES" | "REDACTED";
}

/** API settings cache per instance (seconds). Documented as the propagation delay across instances. */
export const SETTINGS_CACHE_SECONDS = 15;

const P = (permission: PlatformPermission) => ({ by: "PLATFORM" as const, permission });
const H = (permission: Permission) => ({ by: "HOUSE" as const, permission });
const BPS = { kind: "int" as const, min: 0, max: 10000, unit: "bps" as const };

/** Engine policy values — identical to BiddingRulesInput in bidding.ts. */
export const RULE_ENUMS = {
  offIncrementPolicy: ["REJECT", "ACCEPT"],
  advanceResolution: ["IMMEDIATE", "AT_OPEN"],
  proxyReductionPolicy: ["DISALLOW", "ALLOW_ABOVE_PRICE"],
  proxyCancellationPolicy: ["DISALLOW", "WHEN_NOT_LEADING"],
  reserveVisibility: ["HIDDEN", "SHOW_MET"],
  aggregateLimitPolicy: ["NONE", "MAX_COMMITMENT"],
  reopenPolicy: ["DISALLOW", "UNSOLD_ONLY"],
  auctioneerOverridePolicy: ["NONE", "RESERVE_OVERRIDE_WITH_AUTHORIZATION"],
} as const;

export const SETTINGS: readonly SettingDefinition[] = [
  /* ---------------- Platform: general / branding ---------------- */
  { key: "platform.displayName", scope: "PLATFORM", group: "general", type: { kind: "text", minLength: 2, maxLength: 60, nullable: true }, default: null, edit: P("platform.settings"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
  { key: "platform.logoAssetId", scope: "PLATFORM", group: "general", type: { kind: "ref", ref: "platformAsset" }, default: null, edit: P("platform.settings"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
  { key: "platform.faviconAssetId", scope: "PLATFORM", group: "general", type: { kind: "ref", ref: "platformAsset" }, default: null, edit: P("platform.settings"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
  { key: "platform.contactEmail", scope: "PLATFORM", group: "general", type: { kind: "text", maxLength: 254, nullable: true, format: "email" }, default: null, edit: P("platform.settings"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
  { key: "platform.contactPhone", scope: "PLATFORM", group: "general", type: { kind: "text", maxLength: 40, nullable: true, format: "phone" }, default: null, edit: P("platform.settings"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
  /* ---------------- Platform: localisation ---------------- */
  { key: "platform.defaultLocale", scope: "PLATFORM", group: "localisation", type: { kind: "enum", values: LOCALE_CODES }, default: "he", edit: P("platform.settings"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES", constraints: [{ kind: "memberOf", key: "platform.supportedLocales" }] },
  { key: "platform.supportedLocales", scope: "PLATFORM", group: "localisation", type: { kind: "enumList", values: LOCALE_CODES, minItems: 1 }, default: ["he", "en"], edit: P("platform.settings"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES", constraints: [{ kind: "contains", key: "platform.defaultLocale" }] },
  { key: "platform.defaultCurrency", scope: "PLATFORM", group: "localisation", type: { kind: "enum", values: SUPPORTED_CURRENCIES }, default: "ILS", edit: P("platform.settings"), application: "NEW_HOUSES", restartRequired: false, audit: "VALUES", constraints: [{ kind: "memberOf", key: "platform.supportedCurrencies" }] },
  { key: "platform.supportedCurrencies", scope: "PLATFORM", group: "localisation", type: { kind: "enumList", values: SUPPORTED_CURRENCIES, minItems: 1 }, default: [...SUPPORTED_CURRENCIES], edit: P("platform.settings"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES", constraints: [{ kind: "contains", key: "platform.defaultCurrency" }] },
  { key: "platform.defaultTimezone", scope: "PLATFORM", group: "localisation", type: { kind: "text", minLength: 1, maxLength: 64, format: "timezone" }, default: "Asia/Jerusalem", edit: P("platform.settings"), application: "NEW_HOUSES", restartRequired: false, audit: "VALUES" },
  { key: "catalog.defaultPageSize", scope: "PLATFORM", group: "localisation", type: { kind: "int", min: 12, max: 96, unit: "items" }, default: 24, edit: P("platform.settings"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
  /* ---------------- Platform: access ---------------- */
  { key: "registration.open", scope: "PLATFORM", group: "access", type: { kind: "boolean" }, default: true, edit: P("platform.settings"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
  /** Phase 04.7: staff (house members and platform administrators) must use two-factor authentication to enter management. */
  { key: "security.staffMfaRequired", scope: "PLATFORM", group: "access", type: { kind: "boolean" }, default: false, edit: P("platform.settings"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
  /* ---------------- Platform: legal ---------------- */
  { key: "legal.termsUrl", scope: "PLATFORM", group: "legal", type: { kind: "text", maxLength: 300, nullable: true, format: "urlOrPath" }, default: null, edit: P("platform.settings"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
  { key: "legal.privacyUrl", scope: "PLATFORM", group: "legal", type: { kind: "text", maxLength: 300, nullable: true, format: "urlOrPath" }, default: null, edit: P("platform.settings"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
  /* ---------------- Platform: restrictions & defaults houses inherit ---------------- */
  { key: "auction.maxBuyerPremiumBps", scope: "PLATFORM", group: "auctionPolicy", type: BPS, default: 10000, edit: P("platform.settings"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "auction.defaultBuyerPremiumBps", scope: "PLATFORM", group: "auctionPolicy", type: BPS, default: 0, edit: P("platform.settings"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES", constraints: [{ kind: "max", key: "auction.maxBuyerPremiumBps" }] },
  { key: "auction.defaultTaxRateBps", scope: "PLATFORM", group: "auctionPolicy", type: BPS, default: 0, edit: P("platform.settings"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "bidding.offIncrementAcceptAllowed", scope: "PLATFORM", group: "biddingPolicy", type: { kind: "boolean" }, default: true, edit: P("platform.settings"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "bidding.reserveOverrideAllowed", scope: "PLATFORM", group: "biddingPolicy", type: { kind: "boolean" }, default: true, edit: P("platform.settings"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "notifications.houseSenderNameAllowed", scope: "PLATFORM", group: "notificationPolicy", type: { kind: "boolean" }, default: true, edit: P("platform.settings"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
  { key: "limits.defaultMaxActiveAuctions", scope: "PLATFORM", group: "houseLimits", type: { kind: "int", min: 1, max: 10000, nullable: true, unit: "count" }, default: null, edit: P("platform.settings"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
  { key: "limits.defaultMaxLotsPerAuction", scope: "PLATFORM", group: "houseLimits", type: { kind: "int", min: 1, max: 100000, nullable: true, unit: "count" }, default: null, edit: P("platform.settings"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
  { key: "limits.defaultMaxStaffMembers", scope: "PLATFORM", group: "houseLimits", type: { kind: "int", min: 1, max: 1000, nullable: true, unit: "count" }, default: null, edit: P("platform.settings"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },

  /* ---------------- House: auction defaults (initialise new auctions) ---------------- */
  { key: "auction.defaultFormat", scope: "HOUSE", group: "auctionDefaults", type: { kind: "enum", values: ["LIVE", "TIMED"] }, default: "LIVE", edit: H("house.settings"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "auction.buyerPremiumBps", scope: "HOUSE", group: "auctionDefaults", type: BPS, default: 0, inheritsFrom: "auction.defaultBuyerPremiumBps", edit: H("house.settings"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES", constraints: [{ kind: "max", key: "auction.maxBuyerPremiumBps" }] },
  { key: "auction.taxRateBps", scope: "HOUSE", group: "auctionDefaults", type: BPS, default: 0, inheritsFrom: "auction.defaultTaxRateBps", edit: H("house.settings"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "auction.taxBase", scope: "HOUSE", group: "auctionDefaults", type: { kind: "enum", values: ["NONE", "PREMIUM", "HAMMER_AND_PREMIUM"] }, default: "PREMIUM", edit: H("house.settings"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "auction.terms", scope: "HOUSE", group: "auctionDefaults", type: { kind: "text", maxLength: 50000, nullable: true, format: "multiline" }, default: null, edit: H("house.settings"), application: "NEW_AUCTIONS", restartRequired: false, audit: "REDACTED" },
  { key: "auction.shippingInfo", scope: "HOUSE", group: "auctionDefaults", type: { kind: "text", maxLength: 10000, nullable: true, format: "multiline" }, default: null, edit: H("house.settings"), application: "NEW_AUCTIONS", restartRequired: false, audit: "REDACTED" },
  { key: "auction.collectionInfo", scope: "HOUSE", group: "auctionDefaults", type: { kind: "text", maxLength: 10000, nullable: true, format: "multiline" }, default: null, edit: H("house.settings"), application: "NEW_AUCTIONS", restartRequired: false, audit: "REDACTED" },
  { key: "auction.registrationNotes", scope: "HOUSE", group: "auctionDefaults", type: { kind: "text", maxLength: 5000, nullable: true, format: "multiline" }, default: null, edit: H("house.settings"), application: "NEW_AUCTIONS", restartRequired: false, audit: "REDACTED" },
  /* ---------------- House: bidding defaults (rules version 1 at engine initialisation) ---------------- */
  { key: "bidding.defaultScheduleId", scope: "HOUSE", group: "biddingDefaults", type: { kind: "ref", ref: "incrementSchedule" }, default: null, edit: H("auction.rules"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "bidding.directBids", scope: "HOUSE", group: "biddingDefaults", type: { kind: "boolean" }, default: true, edit: H("auction.rules"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "bidding.maxBids", scope: "HOUSE", group: "biddingDefaults", type: { kind: "boolean" }, default: true, edit: H("auction.rules"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "bidding.absenteeBids", scope: "HOUSE", group: "biddingDefaults", type: { kind: "boolean" }, default: true, edit: H("auction.rules"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "bidding.jumpBidsAllowed", scope: "HOUSE", group: "biddingDefaults", type: { kind: "boolean" }, default: true, edit: H("auction.rules"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "bidding.offIncrementPolicy", scope: "HOUSE", group: "biddingDefaults", type: { kind: "enum", values: RULE_ENUMS.offIncrementPolicy }, default: "REJECT", edit: H("auction.rules"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES", constraints: [{ kind: "allowedIf", key: "bidding.offIncrementAcceptAllowed", values: ["ACCEPT"] }] },
  { key: "bidding.advanceResolution", scope: "HOUSE", group: "biddingDefaults", type: { kind: "enum", values: RULE_ENUMS.advanceResolution }, default: "IMMEDIATE", edit: H("auction.rules"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "bidding.proxyReductionPolicy", scope: "HOUSE", group: "biddingDefaults", type: { kind: "enum", values: RULE_ENUMS.proxyReductionPolicy }, default: "DISALLOW", edit: H("auction.rules"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "bidding.proxyCancellationPolicy", scope: "HOUSE", group: "biddingDefaults", type: { kind: "enum", values: RULE_ENUMS.proxyCancellationPolicy }, default: "WHEN_NOT_LEADING", edit: H("auction.rules"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "bidding.reserveVisibility", scope: "HOUSE", group: "biddingDefaults", type: { kind: "enum", values: RULE_ENUMS.reserveVisibility }, default: "SHOW_MET", edit: H("auction.rules"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "bidding.reopenPolicy", scope: "HOUSE", group: "biddingDefaults", type: { kind: "enum", values: RULE_ENUMS.reopenPolicy }, default: "UNSOLD_ONLY", edit: H("auction.rules"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "bidding.auctioneerOverridePolicy", scope: "HOUSE", group: "biddingDefaults", type: { kind: "enum", values: RULE_ENUMS.auctioneerOverridePolicy }, default: "NONE", edit: H("auction.rules"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES", constraints: [{ kind: "allowedIf", key: "bidding.reserveOverrideAllowed", values: ["RESERVE_OVERRIDE_WITH_AUTHORIZATION"] }] },
  /* ---------------- House: bidder approval defaults ---------------- */
  { key: "bidders.approvalRequired", scope: "HOUSE", group: "bidderDefaults", type: { kind: "boolean" }, default: true, edit: H("auction.rules"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "bidders.aggregateLimitPolicy", scope: "HOUSE", group: "bidderDefaults", type: { kind: "enum", values: RULE_ENUMS.aggregateLimitPolicy }, default: "MAX_COMMITMENT", edit: H("auction.rules"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "bidders.defaultPerLotLimit", scope: "HOUSE", group: "bidderDefaults", type: { kind: "money" }, default: null, edit: H("auction.rules"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "bidders.defaultBiddingLimit", scope: "HOUSE", group: "bidderDefaults", type: { kind: "money" }, default: null, edit: H("bidders.review"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
  /* ---------------- House: notifications ---------------- */
  { key: "notifications.senderName", scope: "HOUSE", group: "notifications", type: { kind: "text", minLength: 2, maxLength: 80, nullable: true }, default: null, edit: H("house.settings"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES", constraints: [{ kind: "nonNullIf", key: "notifications.houseSenderNameAllowed" }] },
  { key: "notifications.staffEmail", scope: "HOUSE", group: "notifications", type: { kind: "text", maxLength: 254, nullable: true, format: "email" }, default: null, edit: H("house.settings"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
  { key: "notifications.staffOnNewRegistration", scope: "HOUSE", group: "notifications", type: { kind: "boolean" }, default: false, edit: H("house.settings"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
  { key: "notifications.bidderRegistrationUpdates", scope: "HOUSE", group: "notifications", type: { kind: "boolean" }, default: true, edit: H("house.settings"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
  /* ---------------- House: live auction defaults (package 04; applied when a live session is created) ---------------- */
  { key: "live.autoAdvanceSeconds", scope: "HOUSE", group: "liveDefaults", type: { kind: "int", min: 3, max: 600, nullable: true }, default: null, edit: H("live.manage"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "live.broadcastFailurePolicy", scope: "HOUSE", group: "liveDefaults", type: { kind: "enum", values: ["CONTINUE_WITH_WARNING", "REQUEST_INTERVENTION", "PAUSE_AUCTION"] }, default: "CONTINUE_WITH_WARNING", edit: H("live.manage"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "live.publicBidSources", scope: "HOUSE", group: "liveDefaults", type: { kind: "boolean" }, default: true, edit: H("live.manage"), application: "NEW_AUCTIONS", restartRequired: false, audit: "VALUES" },
  { key: "live.hallDisplayMode", scope: "HOUSE", group: "liveDefaults", type: { kind: "enum", values: ["IMAGE", "PRICE", "COMBINED", "VIDEO"] }, default: "COMBINED", edit: H("live.manage"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
  /* ---------------- House: platform-controlled limits (super admin only) ---------------- */
  { key: "limits.maxActiveAuctions", scope: "HOUSE", group: "limits", type: { kind: "int", min: 1, max: 10000, nullable: true, unit: "count" }, default: null, inheritsFrom: "limits.defaultMaxActiveAuctions", edit: P("platform.houses"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
  { key: "limits.maxLotsPerAuction", scope: "HOUSE", group: "limits", type: { kind: "int", min: 1, max: 100000, nullable: true, unit: "count" }, default: null, inheritsFrom: "limits.defaultMaxLotsPerAuction", edit: P("platform.houses"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
  { key: "limits.maxStaffMembers", scope: "HOUSE", group: "limits", type: { kind: "int", min: 1, max: 1000, nullable: true, unit: "count" }, default: null, inheritsFrom: "limits.defaultMaxStaffMembers", edit: P("platform.houses"), application: "IMMEDIATE", restartRequired: false, audit: "VALUES" },
];

const BY_KEY = new Map(SETTINGS.map((d) => [d.key, d]));

export function settingDefinition(key: string): SettingDefinition | undefined {
  return BY_KEY.get(key);
}

export function settingsFor(scope: SettingScope): SettingDefinition[] {
  return SETTINGS.filter((d) => d.scope === scope);
}

/* ------------------------------------------------------------------ */
/* Validation (pure; used by the API and to pre-validate in the UI)    */
/* ------------------------------------------------------------------ */

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const PHONE = /^\+?[0-9][0-9 ()-]{5,38}$/;
const URL_OR_PATH = /^(https:\/\/[^\s<>"]{3,290}|\/[A-Za-z0-9._~\-/]{0,290})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MINOR = /^[0-9]{1,16}$/;

export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates one value against its definition's type. Returns a stable issue code or null.
 * (Constraints across settings are checked separately by `constraintIssue`.)
 */
export function settingTypeIssue(def: SettingDefinition, value: unknown): string | null {
  const t = def.type;
  switch (t.kind) {
    case "boolean":
      return typeof value === "boolean" ? null : "MUST_BE_BOOLEAN";
    case "int":
      if (value === null) return t.nullable ? null : "REQUIRED";
      if (typeof value !== "number" || !Number.isInteger(value)) return "MUST_BE_INTEGER";
      return value < t.min || value > t.max ? "OUT_OF_RANGE" : null;
    case "enum":
      return typeof value === "string" && t.values.includes(value) ? null : "INVALID_OPTION";
    case "enumList": {
      if (!Array.isArray(value)) return "MUST_BE_LIST";
      if (value.length < t.minItems) return "TOO_FEW_ITEMS";
      if (new Set(value).size !== value.length) return "DUPLICATE_ITEMS";
      return value.every((v) => typeof v === "string" && t.values.includes(v)) ? null : "INVALID_OPTION";
    }
    case "text": {
      if (value === null) return t.nullable ? null : "REQUIRED";
      if (typeof value !== "string") return "MUST_BE_TEXT";
      if (value !== value.trim()) return "UNTRIMMED";
      if (value.length < (t.minLength ?? (t.nullable ? 1 : 0))) return "TOO_SHORT";
      if (value.length > t.maxLength) return "TOO_LONG";
      if (t.format !== "multiline" && hasControlCharacters(value)) return "CONTROL_CHARACTERS";
      if (t.format === "email" && !EMAIL.test(value)) return "INVALID_EMAIL";
      if (t.format === "phone" && !PHONE.test(value)) return "INVALID_PHONE";
      if (t.format === "urlOrPath" && !URL_OR_PATH.test(value)) return "INVALID_URL";
      if (t.format === "timezone" && !isTimeZone(value)) return "INVALID_TIMEZONE";
      return null;
    }
    case "ref":
      if (value === null) return null;
      return typeof value === "string" && UUID.test(value) ? null : "INVALID_REFERENCE";
    case "money": {
      if (value === null) return null;
      if (typeof value !== "object" || Array.isArray(value)) return "MUST_BE_MONEY";
      const m = value as Partial<MoneySettingValue>;
      if (typeof m.amountMinor !== "string" || !MINOR.test(m.amountMinor) || BigInt(m.amountMinor) <= 0n) return "INVALID_AMOUNT";
      if (typeof m.currency !== "string" || !(SUPPORTED_CURRENCIES as readonly string[]).includes(m.currency)) return "INVALID_CURRENCY";
      return Object.keys(m).length === 2 ? null : "MUST_BE_MONEY";
    }
  }
}

/** Checks cross-setting platform restrictions. `effective(key)` returns the effective value. */
export function constraintIssue(def: SettingDefinition, value: SettingValue, effective: (key: string) => SettingValue): string | null {
  for (const c of def.constraints ?? []) {
    const other = effective(c.key);
    switch (c.kind) {
      case "max":
        if (typeof value === "number" && typeof other === "number" && value > other) return "EXCEEDS_PLATFORM_MAXIMUM";
        break;
      case "allowedIf":
        if (other === false && c.values.includes(value as string)) return "NOT_ALLOWED_BY_PLATFORM";
        break;
      case "nonNullIf":
        if (other === false && value !== null) return "NOT_ALLOWED_BY_PLATFORM";
        break;
      case "memberOf":
        if (Array.isArray(other) && !other.includes(value as string)) return "NOT_IN_SUPPORTED_LIST";
        break;
      case "contains":
        if (Array.isArray(value) && typeof other === "string" && !value.includes(other)) return "MUST_INCLUDE_DEFAULT";
        break;
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Effective values                                                    */
/* ------------------------------------------------------------------ */

export type SettingSource = "DEFAULT" | "PLATFORM" | "HOUSE";

/**
 * Resolves the effective value of every setting of a scope.
 *  PLATFORM: stored platform value, else the code default.
 *  HOUSE:    stored house value, else the inherited platform value, else the code default.
 * A stored value that no longer satisfies a platform restriction is reported as `restricted`
 * and the API clamps it (falls back to the inherited/default value) — see `effectiveHouseValue`.
 */
export function resolvePlatform(stored: ReadonlyMap<string, SettingValue>): Map<string, { value: SettingValue; source: SettingSource }> {
  const out = new Map<string, { value: SettingValue; source: SettingSource }>();
  for (const d of settingsFor("PLATFORM")) {
    out.set(d.key, stored.has(d.key) ? { value: stored.get(d.key)!, source: "PLATFORM" } : { value: d.default, source: "DEFAULT" });
  }
  return out;
}

export function resolveHouse(
  platform: ReadonlyMap<string, { value: SettingValue; source: SettingSource }>,
  stored: ReadonlyMap<string, SettingValue>,
): Map<string, { value: SettingValue; source: SettingSource; inherited: SettingValue; overriddenButRestricted: boolean }> {
  const out = new Map<string, { value: SettingValue; source: SettingSource; inherited: SettingValue; overriddenButRestricted: boolean }>();
  const effPlatform = (k: string) => platform.get(k)?.value ?? settingDefinition(k)?.default ?? null;
  for (const d of settingsFor("HOUSE")) {
    const inheritedEntry = d.inheritsFrom ? platform.get(d.inheritsFrom) : undefined;
    const inherited = inheritedEntry ? inheritedEntry.value : d.default;
    const inheritedSource: SettingSource = inheritedEntry ? (inheritedEntry.source === "DEFAULT" ? "DEFAULT" : "PLATFORM") : "DEFAULT";
    if (stored.has(d.key)) {
      const v = stored.get(d.key)!;
      // A platform restriction tightened after the house saved its value: the restriction wins.
      if (constraintIssue(d, v, effPlatform)) {
        out.set(d.key, { value: inherited, source: inheritedSource, inherited, overriddenButRestricted: true });
      } else {
        out.set(d.key, { value: v, source: "HOUSE", inherited, overriddenButRestricted: false });
      }
    } else {
      out.set(d.key, { value: inherited, source: inheritedSource, inherited, overriddenButRestricted: false });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* DTOs                                                                */
/* ------------------------------------------------------------------ */

export interface SettingEntryDto {
  key: string;
  scope: SettingScope;
  group: SettingGroup;
  type: SettingType;
  /** Effective value (what the business logic uses). */
  value: SettingValue;
  source: SettingSource;
  /** Value a reset returns to (inherited platform value or code default). */
  defaultValue: SettingValue;
  /** Optimistic-concurrency version of the stored row; 0 when nothing is stored. */
  version: number;
  editable: boolean;
  application: SettingApplication;
  restartRequired: false;
  /** The stored house value is ignored because a platform restriction now forbids it. */
  restricted: boolean;
  updatedAt: string | null;
  updatedBy: { name: string } | null;
}

export interface SettingChangeInput {
  key: string;
  /** New value; omit with `reset: true` to delete the stored value (back to inherited/default). */
  value?: SettingValue;
  reset?: boolean;
  /** Version the client last read (0 = nothing stored). Mismatch → 409 SETTING_VERSION_CONFLICT. */
  expectedVersion: number;
}

export interface SettingsUpdateInput {
  changes: SettingChangeInput[];
  reason?: string | null;
}

export interface SettingHistoryDto {
  id: string;
  key: string;
  version: number;
  previousValue: SettingValue | undefined;
  newValue: SettingValue | undefined;
  reset: boolean;
  reason: string | null;
  actor: { name: string; email: string } | null;
  requestId: string | null;
  createdAt: string;
}

/** Public, non-sensitive site configuration consumed by the web app (cached briefly). */
export interface PublicSiteConfigDto {
  displayName: string | null;
  logoUrl: string | null;
  faviconUrl: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  defaultLocale: LocaleCode;
  supportedLocales: LocaleCode[];
  defaultCurrency: string;
  supportedCurrencies: string[];
  defaultTimezone: string;
  defaultPageSize: number;
  registrationOpen: boolean;
  termsUrl: string | null;
  privacyUrl: string | null;
}

/** True when the string contains C0 control characters (U+0000–U+001F). */
function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i++) if (value.charCodeAt(i) < 0x20) return true;
  return false;
}
