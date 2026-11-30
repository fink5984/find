import { describe, expect, it } from "vitest";
import { mapCategory, normalizeCategoryKey } from "./category-mapper.js";
import { ImportConfigError, loadTargets, parseTargets, rightsDecision, type TargetHouse } from "./config.js";

const house = (rights: Partial<TargetHouse["rights"]> = {}): TargetHouse => ({
  code: "fict",
  slug: "fict",
  displayName: { he: "בדיוני" },
  timezone: "Asia/Jerusalem",
  websiteUrl: null,
  discoveryUrls: [],
  rights: { status: "UNVERIFIED", reference: null, allowText: false, allowImages: false, allowPublish: false, ...rights },
});

describe("import targets & content rights", () => {
  it("the committed configuration targets exactly the three houses; only owner-confirmed houses (Tiferet, Genazym) are authorized", () => {
    const targets = loadTargets();
    expect(targets.houses.map((h) => h.code)).toEqual(["tiferet", "genazym", "torahauctions"]);
    for (const h of targets.houses) expect(h.rights.status).toBe(["tiferet", "genazym"].includes(h.code) ? "AUTHORIZED" : "UNVERIFIED");
  });

  it("rejects authorization without a recorded reference, or permissions without authorization", () => {
    expect(() => parseTargets({ provider: "p", houses: [house({ status: "AUTHORIZED", allowText: true })] })).toThrow(ImportConfigError);
    expect(() => parseTargets({ provider: "p", houses: [house({ allowText: true })] })).toThrow(ImportConfigError);
    expect(() => parseTargets({ provider: "p", houses: [house({ status: "AUTHORIZED", reference: "Agreement 2026-11-30", allowPublish: true })] })).toThrow(/allowPublish requires allowText/);
    expect(() => parseTargets({ provider: "p", houses: [{ ...house(), timezone: "Mars/Olympus" }] })).toThrow(/timezone/);
    expect(parseTargets({ provider: "p", houses: [house({ status: "AUTHORIZED", reference: "Agreement 2026-11-30", allowText: true })] }).houses).toHaveLength(1);
  });

  it("decides per house what may be persisted, copied and published", () => {
    expect(rightsDecision(house())).toMatchObject({ persistText: false, persistImages: false, publish: false });
    expect(rightsDecision(house()).blockers[0]).toMatch(/UNVERIFIED/);
    const textOnly = rightsDecision(house({ status: "AUTHORIZED", reference: "ref-1", allowText: true }));
    expect(textOnly).toMatchObject({ persistText: true, persistImages: false, publish: false });
    expect(textOnly.blockers).toHaveLength(2);
    expect(rightsDecision(house({ status: "AUTHORIZED", reference: "ref-1", allowText: true, allowImages: true, allowPublish: true }))).toMatchObject({ persistText: true, persistImages: true, publish: true, blockers: [] });
    expect(rightsDecision(house({ status: "REVOKED" })).persistText).toBe(false);
  });
});

describe("category mapping", () => {
  const slugs = new Set(["books-manuscripts", "judaica", "maps-prints", "coins-medals", "art-design"]);

  it("normalizes spelling variants, quotes, points and case", () => {
    expect(normalizeCategoryKey('חב"ד - ליובאוויטש')).toBe("חבד ליובאוויטש");
    expect(normalizeCategoryKey("אדמו״רים")).toBe("אדמורים");
    expect(normalizeCategoryKey("  Early   Editions ")).toBe("early editions");
    expect(normalizeCategoryKey("שָׁלוֹם")).toBe("שלום");
  });

  it("maps clear source categories onto existing FIND categories (he/en variants agree)", () => {
    expect(mapCategory({ en: "Hassidic Sefarim", he: "ספרי חסידות" }, slugs)).toBe("books-manuscripts");
    expect(mapCategory({ en: "Chassidic Sefarim", he: "ספרי חסידות" }, slugs)).toBe("books-manuscripts");
    expect(mapCategory({ he: "כתבי יד ומכתבים" }, slugs)).toBe("books-manuscripts");
    expect(mapCategory({ en: "Judaica", he: "יודאיקה ותשמישי קדושה" }, slugs)).toBe("judaica");
    expect(mapCategory({ en: "Artifacts of Tzaddikim", he: "חפצי צדיקים" }, slugs)).toBe("judaica");
    // "Imprints" / "דפוסי" are printing presses of books, not prints.
    expect(mapCategory({ en: "Slavuta & Zhitomir Imprints", he: "דפוסי סלאוויטא - זיטאמיר" }, slugs)).toBe("books-manuscripts");
  });

  it("leaves ambiguous categories unmapped instead of inventing a classification", () => {
    expect(mapCategory({ en: "Satmar", he: "סאטמר" }, slugs)).toBeNull();
    expect(mapCategory({ en: "Rabbis of Jerusalem", he: "רבני ירושלים" }, slugs)).toBeNull();
    expect(mapCategory({ en: "Specials", he: "מיוחדים" }, slugs)).toBeNull();
    expect(mapCategory(null, slugs)).toBeNull();
    expect(mapCategory({ en: "Judaica" }, new Set(["books-manuscripts"]))).toBeNull();
  });
});
