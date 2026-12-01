import { describe, expect, it } from "vitest";
import { en } from "@/i18n/dictionaries/en";
import { he } from "@/i18n/dictionaries/he";
import { formatEstimate, formatMoney } from "@/i18n/format";
import { qs, routes } from "./routes";
import { parseAuctionList, parseLotSearch } from "./search-params";

describe("formatMoney", () => {
  it("formats exact minor units with locale conventions", () => {
    expect(formatMoney({ amountMinor: "120000", currency: "USD" }, "en")).toBe("$1,200");
    expect(formatMoney({ amountMinor: "120050", currency: "USD" }, "en")).toBe("$1,200.50");
    expect(formatMoney({ amountMinor: "120000", currency: "ILS" }, "he")).toBe("₪1,200");
  });

  it("leads with the currency symbol in every locale (Phase 04.7)", () => {
    expect(formatMoney({ amountMinor: "50000", currency: "USD" }, "he")).toBe("$500");
    expect(formatMoney({ amountMinor: "2500000", currency: "USD" }, "he")).toBe("$25,000");
    expect(formatMoney({ amountMinor: "98000", currency: "EUR" }, "en")).toBe("€980");
    expect(formatMoney({ amountMinor: "120000", currency: "CHF" }, "he")).toBe("CHF 1,200");
    expect(formatMoney({ amountMinor: "1500", currency: "JPY" }, "en")).toBe("¥1,500");
    expect(formatMoney({ amountMinor: "-50000", currency: "USD" }, "en")).toBe("-$500");
  });

  it("emits no bidi control marks (amounts are rendered in an LTR isolate)", () => {
    const range = formatEstimate({ amountMinor: "600000", currency: "ILS" }, { amountMinor: "800000", currency: "ILS" }, "he")!;
    expect(range).not.toMatch(/[\u200e\u200f\u061c]/);
    expect(range.indexOf("6,000")).toBeLessThan(range.indexOf("8,000"));
    expect(formatMoney({ amountMinor: "400000", currency: "ILS" }, "he")).not.toMatch(/[\u200e\u200f]/);
  });

  it("does not lose precision for very large amounts", () => {
    expect(formatMoney({ amountMinor: "900719925474099312", currency: "USD" }, "en")).toBe("$9,007,199,254,740,993.12");
  });

  it("formats estimate ranges", () => {
    expect(formatEstimate({ amountMinor: "150000", currency: "USD" }, { amountMinor: "200000", currency: "USD" }, "en")).toBe("$1,500–2,000");
    expect(formatEstimate({ amountMinor: "600000", currency: "ILS" }, { amountMinor: "800000", currency: "ILS" }, "he")).toBe("₪6,000–8,000");
    expect(formatEstimate({ amountMinor: "150000", currency: "USD" }, null, "en")).toBe("$1,500");
    expect(formatEstimate(null, null, "en")).toBeNull();
  });
});

describe("parseLotSearch", () => {
  it("keeps valid values and drops invalid ones to defaults", () => {
    expect(parseLotSearch({ q: "  vase ", category: "art-design", sort: "price_desc", page: "2", when: "past" })).toEqual({
      q: "vase",
      category: "art-design",
      house: undefined,
      when: "past",
      whenExplicit: true,
      sort: "price_desc",
      page: 2,
    });
    expect(parseLotSearch({ category: "../x", sort: "drop", page: "-4", when: "x", q: "   " })).toEqual({
      q: undefined,
      category: undefined,
      house: undefined,
      when: "upcoming",
      whenExplicit: false,
      sort: "catalog",
      page: 1,
    });
    expect(parseLotSearch({ page: ["3", "4"] }).page).toBe(3);
    expect(parseLotSearch({ when: "upcoming" }).whenExplicit).toBe(true);
  });

  it("defaults past auctions to latest-first", () => {
    expect(parseAuctionList({ when: "past" }).sort).toBe("starts_latest");
    expect(parseAuctionList({}).sort).toBe("starts_soon");
  });

  it("marks the time window and sort as automatic unless the URL names them", () => {
    expect(parseAuctionList({})).toMatchObject({ when: "upcoming", whenExplicit: false, sortExplicit: false });
    expect(parseAuctionList({ when: "upcoming", sort: "title" })).toMatchObject({ whenExplicit: true, sortExplicit: true });
    expect(parseAuctionList({ when: "soon" }).whenExplicit).toBe(false);
  });

  it("keeps an explicitly chosen 'upcoming' window in URLs", () => {
    expect(routes.lots("he", { when: "upcoming" })).toBe("/he/lots?when=upcoming");
    expect(routes.lots("he", {})).toBe("/he/lots");
    expect(routes.auctions("he", { when: "upcoming", page: 1 })).toBe("/he/auctions?when=upcoming");
  });
});

describe("routes", () => {
  it("omits defaults and encodes segments", () => {
    expect(routes.lots("he", { q: "כד", page: 1, sort: "catalog" })).toBe("/he/lots?q=%D7%9B%D7%93");
    expect(routes.lot("en", "a", "b", "24A")).toBe("/en/houses/a/auctions/b/lots/24A");
    expect(qs({ a: undefined, b: "" })).toBe("");
  });
});

describe("dictionaries", () => {
  it("have identical key structure in every locale", () => {
    const shape = (o: object, prefix = ""): string[] =>
      Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? shape(v as object, `${prefix}${k}.`) : [`${prefix}${k}:${typeof v}`]));
    expect(shape(en).sort()).toEqual(shape(he).sort());
  });
});
