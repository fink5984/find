import { describe, expect, it } from "vitest";
import { auctionNumberFrom, clip, dataHash, mapResult, normalizeCatalog, sanitizeText, titleFromDescription, toMinor, zonedToUtc } from "./normalize.js";

/** Fictional catalogue document in the source feed's shape (no real data). */
function feedDoc(overrides: { lots?: Record<string, unknown>[]; catalog?: Record<string, unknown> } = {}) {
  return {
    schema: "bidspirit-bots-feed/1",
    catalog: { key: 900001, number: "12", date: "2026-02-03", time: "20:00", state: "ENDED", currency: "USD", buyersPremiumPercent: 25, lotsCount: 3, name: { he: "מכירה בדיונית", en: "Fictional sale" }, url: "https://example.test/catalog/900001", ...overrides.catalog },
    lots: overrides.lots ?? [
      { id: 1, lotNumber: "1", title: { he: "כותרת א", en: "Title A" }, description: { he: "תיאור\n \n \n  \n שני", en: "description" }, startPrice: 100, estimateMin: 150, estimateMax: 200, sold: true, soldPrice: 1234, soldDate: "2026-02-03", images: ["https://img.test/a1.jpg", "https://img.test/a2.jpg"], tags: ["t1"], category: { he: "ספרי חסידות", en: "Hassidic Sefarim" } },
      { id: 2, lotNumber: "24A", description: { he: "שורה ראשונה של התיאור\nשורה שנייה" }, startPrice: 50, sold: false, images: [] },
      { id: 3, lotNumber: "3", description: { he: "פריט שהוסר" }, startPrice: 10, sold: false, removedFromAuction: true, images: ["https://img.test/c.jpg"] },
    ],
  };
}
const ctx = { houseCode: "fict", provider: "test-feed", timezone: "Asia/Jerusalem", catalogKey: "900001" };

describe("sanitizeText (XSS + formatting)", () => {
  it("removes markup and scripts, keeps words, punctuation and paragraphs", () => {
    expect(sanitizeText('שלום <script>alert("x")</script><b>עולם</b>!<br>שורה')).toBe("שלום עולם!\nשורה");
    expect(sanitizeText('<img src=x onerror="alert(1)">טקסט')).toBe("טקסט");
    expect(sanitizeText("&lt;script&gt;alert(1)&lt;/script&gt; <p>x</p>")).toBe("alert(1) x");
  });
  it("collapses whitespace-only lines into one paragraph break and strips control characters", () => {
    expect(sanitizeText("א.  \n \n \n  \n \n ב, ג;\u0007​")).toBe("א.\n\nב, ג;");
    expect(sanitizeText("   ")).toBeNull();
    expect(sanitizeText(null)).toBeNull();
  });
});

describe("money (exact minor units)", () => {
  it("converts integers and decimals without floating-point error", () => {
    expect(toMinor(400, "USD")).toBe(40000n);
    expect(toMinor(1234.5, "USD")).toBe(123450n);
    expect(toMinor(0.3, "USD")).toBe(30n);
    expect(toMinor("19.99", "ILS")).toBe(1999n);
    expect(toMinor(1500, "JPY")).toBe(1500n);
    expect(toMinor(9_000_000_000, "USD")).toBe(900_000_000_000n);
  });
  it("returns null for missing values and refuses unrepresentable ones", () => {
    expect(toMinor(null, "USD")).toBeNull();
    expect(toMinor(undefined, "USD")).toBeNull();
    expect(() => toMinor(1.234, "USD")).toThrow();
    expect(() => toMinor(-5, "USD")).toThrow();
    expect(() => toMinor("12,00", "USD")).toThrow();
  });
});

describe("time", () => {
  it("interprets the source's local date/time in the house timezone (DST aware)", () => {
    expect(zonedToUtc("2026-02-03", "20:00", "Asia/Jerusalem").toISOString()).toBe("2026-02-03T18:00:00.000Z");
    expect(zonedToUtc("2025-07-08", "20:00", "Asia/Jerusalem").toISOString()).toBe("2025-07-08T17:00:00.000Z");
    expect(zonedToUtc("2026-11-29", "13:00", "America/New_York").toISOString()).toBe("2026-11-29T18:00:00.000Z");
    expect(zonedToUtc("2026-06-07", null, "America/New_York").toISOString()).toBe("2026-06-07T04:00:00.000Z");
  });
});

describe("auction numbers and sessions", () => {
  it("keeps FIND-compatible numbers, extracts a single embedded number, and separates parts", () => {
    expect(auctionNumberFrom("69", null)).toBe("69");
    expect(auctionNumberFrom("תפארת - מכירה 99", null)).toBe("99");
    expect(auctionNumberFrom("17", "1")).toBe("17-1");
    expect(auctionNumberFrom("17", "2")).toBe("17-2");
    expect(auctionNumberFrom("21-2", null)).toBe("21-2");
    expect(auctionNumberFrom("מכירה 3 חלק 4", null)).toBeNull();
    expect(auctionNumberFrom(null, null)).toBeNull();
  });
});

describe("results are taken from the source, never inferred", () => {
  it("maps sold / unsold / withdrawn / unknown", () => {
    expect(mapResult({ sold: true, soldPrice: 1600 }, "ENDED", "USD", false)).toMatchObject({ status: "SOLD", lotStatus: "SOLD", soldPriceMinor: 160000n, soldPriceBasis: "UNSPECIFIED" });
    expect(mapResult({ sold: false }, "ENDED", "USD", false)).toMatchObject({ status: "UNSOLD", lotStatus: "UNSOLD", soldPriceMinor: null });
    expect(mapResult({ sold: false, removedFromAuction: true }, "ENDED", "USD", false)).toMatchObject({ status: "WITHDRAWN", lotStatus: "WITHDRAWN" });
    expect(mapResult({ sold: false }, "RUNNING", "USD", false)).toMatchObject({ status: "RESULT_UNKNOWN" });
    expect(mapResult({}, "ENDED", "USD", false)).toMatchObject({ status: "RESULT_UNKNOWN" });
  });
  it("a sold lot without a published price stays SOLD with no price (never unsold, never invented)", () => {
    expect(mapResult({ sold: true }, "ENDED", "USD", false)).toMatchObject({ status: "SOLD", soldPriceMinor: null, soldPriceBasis: null });
    expect(mapResult({ sold: true, soldPrice: 999 }, "ENDED", "USD", true)).toMatchObject({ status: "SOLD", soldPriceMinor: null });
  });
});

describe("normalizeCatalog", () => {
  it("maps the header to a closed historical auction in the house timezone", () => {
    const { auction } = normalizeCatalog(feedDoc(), ctx);
    expect(auction).toMatchObject({ sourceAuctionId: "900001", auctionNumber: "12", slug: "sale-12-900001", title: "מכירה בדיונית", format: "LIVE", currency: "USD", buyerPremiumBps: 2500, sourceState: "ENDED" });
    expect(auction.startsAt.toISOString()).toBe("2026-02-03T18:00:00.000Z");
    expect(auction.sourceContent.name).toEqual({ he: "מכירה בדיונית", en: "Fictional sale" });
  });

  it("keeps multilingual originals, alphanumeric lot numbers, image order and exact prices", () => {
    const { lots, issues, languages } = normalizeCatalog(feedDoc(), ctx);
    expect(lots.map((l) => l.lotNumber)).toEqual(["1", "24A", "3"]);
    const [a, b, c] = lots;
    expect(a!.title).toBe("כותרת א");
    expect(a!.description).toBe("תיאור\n\nשני");
    expect((a!.sourceContent.texts as Record<string, Record<string, string>>).title).toEqual({ he: "כותרת א", en: "Title A" });
    expect(a!.images).toEqual([{ url: "https://img.test/a1.jpg", position: 0 }, { url: "https://img.test/a2.jpg", position: 1 }]);
    expect(a!).toMatchObject({ startingPriceMinor: 10000n, estimateLowMinor: 15000n, estimateHighMinor: 20000n });
    expect(a!.result).toMatchObject({ status: "SOLD", soldPriceMinor: 123400n });
    expect(a!.result.soldAt?.toISOString()).toBe("2026-02-02T22:00:00.000Z");
    expect(b!.title).toBe("שורה ראשונה של התיאור");
    expect(b!.sourceContent.titleDerived).toBe(true);
    expect(b!.result.status).toBe("UNSOLD");
    expect(c!.result.status).toBe("WITHDRAWN");
    expect(languages).toEqual(["en", "he"]);
    expect(issues.map((i) => i.code)).toContain("LOT_WITHOUT_IMAGES");
  });

  it("reports (and skips) lot numbers FIND cannot represent and duplicates; never renumbers", () => {
    const doc = feedDoc({ lots: [
      { id: 10, lotNumber: "A", description: { he: "x" }, startPrice: 1, sold: false, images: [] },
      { id: 11, lotNumber: "5", description: { he: "x" }, startPrice: 1, sold: false, images: [] },
      { id: 12, lotNumber: "5", description: { he: "y" }, startPrice: 1, sold: false, images: [] },
    ] });
    const { lots, issues, sourceLotCount } = normalizeCatalog(doc, ctx);
    expect(sourceLotCount).toBe(3);
    expect(lots.map((l) => l.sourceLotId)).toEqual(["11"]);
    expect(issues.map((i) => i.code)).toEqual(expect.arrayContaining(["LOT_NUMBER_UNSUPPORTED", "LOT_NUMBER_DUPLICATE"]));
  });

  it("is deterministic: identical input → identical hashes; changed text → changed hash", () => {
    const first = normalizeCatalog(feedDoc(), ctx);
    const again = normalizeCatalog(feedDoc(), ctx);
    expect(again.lots.map((l) => l.hash)).toEqual(first.lots.map((l) => l.hash));
    expect(again.auction.hash).toBe(first.auction.hash);
    const doc = feedDoc();
    (doc.lots[0]!.description as Record<string, string>).he = "תיאור מתוקן";
    const changed = normalizeCatalog(doc, ctx);
    expect(changed.lots[0]!.hash).not.toBe(first.lots[0]!.hash);
    expect(changed.lots[1]!.hash).toBe(first.lots[1]!.hash);
  });

  it("drops an inverted estimate range instead of guessing", () => {
    const doc = feedDoc({ lots: [{ id: 1, lotNumber: "1", description: { he: "x" }, startPrice: 1, estimateMin: 500, estimateMax: 100, sold: false, images: [] }] });
    const { lots, issues } = normalizeCatalog(doc, ctx);
    expect(lots[0]).toMatchObject({ estimateLowMinor: null, estimateHighMinor: null });
    expect(issues.map((i) => i.code)).toContain("ESTIMATE_RANGE_INVERTED");
  });

  it("refuses a document for a different catalogue", () => {
    expect(() => normalizeCatalog(feedDoc(), { ...ctx, catalogKey: "1" })).toThrow();
  });
});

describe("helpers", () => {
  it("clips at a word boundary and derives titles from the description's first line", () => {
    expect(clip("one two three four", 10)).toBe("one two…");
    expect(titleFromDescription("\n  first line  \nsecond")).toBe("first line");
    expect(titleFromDescription(null)).toBeNull();
  });
  it("hashes canonically (key order independent, bigint safe)", () => {
    expect(dataHash({ a: 1n, b: [1, { c: 2, d: 3 }] })).toBe(dataHash({ b: [1, { d: 3, c: 2 }], a: 1n }));
  });
});
