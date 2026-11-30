import { describe, expect, it } from "vitest";
import {
  constraintIssue,
  hasPlatformPermission,
  PLATFORM_PERMISSIONS,
  resolveHouse,
  resolvePlatform,
  settingDefinition,
  SETTINGS,
  settingsFor,
  settingTypeIssue,
  type SettingValue,
} from "./index.js";

const def = (key: string) => {
  const d = settingDefinition(key);
  if (!d) throw new Error(`unknown ${key}`);
  return d;
};

describe("settings registry integrity", () => {
  it("has unique keys and valid defaults for every definition", () => {
    expect(new Set(SETTINGS.map((d) => d.key)).size).toBe(SETTINGS.length);
    for (const d of SETTINGS) expect(settingTypeIssue(d, d.default), d.key).toBeNull();
  });

  it("inheritance always points at an existing PLATFORM setting of the same type kind", () => {
    for (const d of settingsFor("HOUSE").filter((x) => x.inheritsFrom)) {
      const parent = def(d.inheritsFrom!);
      expect(parent.scope).toBe("PLATFORM");
      expect(parent.type.kind).toBe(d.type.kind);
    }
  });

  it("constraints reference PLATFORM settings, so houses can never relax a platform restriction", () => {
    for (const d of settingsFor("HOUSE")) for (const c of d.constraints ?? []) expect(def(c.key).scope).toBe("PLATFORM");
  });

  it("platform settings are only editable through platform permissions; nothing needs a restart", () => {
    for (const d of settingsFor("PLATFORM")) expect(d.edit.by).toBe("PLATFORM");
    for (const d of SETTINGS) expect(d.restartRequired).toBe(false);
  });

  it("contains no infrastructure configuration or secrets", () => {
    for (const d of SETTINGS) expect(d.key).not.toMatch(/secret|password|database|smtp|s3|token|apikey|connection/i);
  });
});

describe("type validation", () => {
  it("validates integers, ranges and nullability", () => {
    expect(settingTypeIssue(def("auction.maxBuyerPremiumBps"), 2500)).toBeNull();
    expect(settingTypeIssue(def("auction.maxBuyerPremiumBps"), 10001)).toBe("OUT_OF_RANGE");
    expect(settingTypeIssue(def("auction.maxBuyerPremiumBps"), 12.5)).toBe("MUST_BE_INTEGER");
    expect(settingTypeIssue(def("auction.maxBuyerPremiumBps"), null)).toBe("REQUIRED");
    expect(settingTypeIssue(def("limits.defaultMaxLotsPerAuction"), null)).toBeNull();
    expect(settingTypeIssue(def("limits.defaultMaxLotsPerAuction"), 0)).toBe("OUT_OF_RANGE");
  });

  it("validates text formats", () => {
    expect(settingTypeIssue(def("platform.contactEmail"), "info@find.example")).toBeNull();
    expect(settingTypeIssue(def("platform.contactEmail"), "nope")).toBe("INVALID_EMAIL");
    expect(settingTypeIssue(def("platform.contactEmail"), " a@b.co")).toBe("UNTRIMMED");
    expect(settingTypeIssue(def("platform.contactEmail"), "")).toBe("TOO_SHORT");
    expect(settingTypeIssue(def("legal.termsUrl"), "/he/terms")).toBeNull();
    expect(settingTypeIssue(def("legal.termsUrl"), "https://find.example/terms")).toBeNull();
    expect(settingTypeIssue(def("legal.termsUrl"), "javascript:alert(1)")).toBe("INVALID_URL");
    expect(settingTypeIssue(def("legal.termsUrl"), "http://insecure.example")).toBe("INVALID_URL");
    expect(settingTypeIssue(def("platform.defaultTimezone"), "Europe/London")).toBeNull();
    expect(settingTypeIssue(def("platform.defaultTimezone"), "Mars/Olympus")).toBe("INVALID_TIMEZONE");
    expect(settingTypeIssue(def("platform.displayName"), "FIND\nX")).toBe("CONTROL_CHARACTERS");
  });

  it("validates enums, lists and references", () => {
    expect(settingTypeIssue(def("platform.defaultLocale"), "fr")).toBe("INVALID_OPTION");
    expect(settingTypeIssue(def("platform.supportedLocales"), [])).toBe("TOO_FEW_ITEMS");
    expect(settingTypeIssue(def("platform.supportedLocales"), ["he", "he"])).toBe("DUPLICATE_ITEMS");
    expect(settingTypeIssue(def("platform.supportedCurrencies"), ["ILS", "JPY"])).toBe("INVALID_OPTION");
    expect(settingTypeIssue(def("bidding.defaultScheduleId"), "not-a-uuid")).toBe("INVALID_REFERENCE");
    expect(settingTypeIssue(def("bidding.defaultScheduleId"), "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b")).toBeNull();
  });

  it("validates money as an exact minor-unit string with a supported currency", () => {
    const d = def("bidders.defaultPerLotLimit");
    expect(settingTypeIssue(d, { amountMinor: "500000", currency: "ILS" })).toBeNull();
    expect(settingTypeIssue(d, { amountMinor: 5000, currency: "ILS" })).toBe("INVALID_AMOUNT");
    expect(settingTypeIssue(d, { amountMinor: "50.5", currency: "ILS" })).toBe("INVALID_AMOUNT");
    expect(settingTypeIssue(d, { amountMinor: "0", currency: "ILS" })).toBe("INVALID_AMOUNT");
    expect(settingTypeIssue(d, { amountMinor: "100", currency: "XYZ" })).toBe("INVALID_CURRENCY");
    expect(settingTypeIssue(d, { amountMinor: "100", currency: "ILS", extra: 1 })).toBe("MUST_BE_MONEY");
  });
});

describe("platform restrictions", () => {
  const platform = (overrides: Record<string, SettingValue>) => {
    const eff = resolvePlatform(new Map(Object.entries(overrides)));
    return (k: string) => eff.get(k)!.value;
  };

  it("caps the buyer's premium at the platform maximum", () => {
    expect(constraintIssue(def("auction.buyerPremiumBps"), 3000, platform({ "auction.maxBuyerPremiumBps": 2500 }))).toBe("EXCEEDS_PLATFORM_MAXIMUM");
    expect(constraintIssue(def("auction.buyerPremiumBps"), 2500, platform({ "auction.maxBuyerPremiumBps": 2500 }))).toBeNull();
  });

  it("forbids engine policies the platform disallows", () => {
    expect(constraintIssue(def("bidding.offIncrementPolicy"), "ACCEPT", platform({ "bidding.offIncrementAcceptAllowed": false }))).toBe("NOT_ALLOWED_BY_PLATFORM");
    expect(constraintIssue(def("bidding.offIncrementPolicy"), "REJECT", platform({ "bidding.offIncrementAcceptAllowed": false }))).toBeNull();
    expect(constraintIssue(def("notifications.senderName"), "Beit Arava", platform({ "notifications.houseSenderNameAllowed": false }))).toBe("NOT_ALLOWED_BY_PLATFORM");
  });

  it("keeps the default locale/currency inside the supported lists", () => {
    expect(constraintIssue(def("platform.supportedLocales"), ["en"], platform({}))).toBe("MUST_INCLUDE_DEFAULT");
    expect(constraintIssue(def("platform.defaultCurrency"), "GBP", platform({ "platform.supportedCurrencies": ["ILS"] }))).toBe("NOT_IN_SUPPORTED_LIST");
  });
});

describe("inheritance", () => {
  it("house values inherit platform defaults until overridden, and expose their source", () => {
    const p = resolvePlatform(new Map<string, SettingValue>([["auction.defaultBuyerPremiumBps", 2000]]));
    const inherited = resolveHouse(p, new Map()).get("auction.buyerPremiumBps")!;
    expect(inherited).toMatchObject({ value: 2000, source: "PLATFORM", inherited: 2000 });
    const own = resolveHouse(p, new Map<string, SettingValue>([["auction.buyerPremiumBps", 1500]])).get("auction.buyerPremiumBps")!;
    expect(own).toMatchObject({ value: 1500, source: "HOUSE", inherited: 2000 });
    const coded = resolveHouse(resolvePlatform(new Map()), new Map()).get("auction.buyerPremiumBps")!;
    expect(coded).toMatchObject({ value: 0, source: "DEFAULT" });
  });

  it("a platform restriction tightened later overrides a stored house value", () => {
    const p = resolvePlatform(new Map<string, SettingValue>([["auction.maxBuyerPremiumBps", 1000], ["auction.defaultBuyerPremiumBps", 800]]));
    const r = resolveHouse(p, new Map<string, SettingValue>([["auction.buyerPremiumBps", 2500]])).get("auction.buyerPremiumBps")!;
    expect(r).toMatchObject({ value: 800, overriddenButRestricted: true });
  });
});

describe("platform permissions", () => {
  it("only SUPER_ADMIN holds platform permissions", () => {
    for (const p of PLATFORM_PERMISSIONS) {
      expect(hasPlatformPermission("SUPER_ADMIN", p)).toBe(true);
      expect(hasPlatformPermission("USER", p)).toBe(false);
    }
  });
});
