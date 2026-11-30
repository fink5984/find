/**
 * Maps source categories onto the EXISTING FIND categories (category table) — conservatively.
 * Hebrew/English variants, spelling, plural forms, punctuation and case are normalized before
 * matching; anything without a clear match stays uncategorized (category_id NULL) and the
 * source category is preserved in lot.source_content. No new taxonomy is invented.
 */
import type { LangText } from "./types.js";

/** Lower-case, strip Hebrew points/cantillation, quotes, geresh/gershayim, punctuation; collapse spaces. */
export function normalizeCategoryKey(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0591-\u05C7]/g, "") // niqqud + cantillation
    .replace(/[\u0300-\u036F]/g, "") // Latin diacritics
    .replace(/["'`׳״‘’“”]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

interface Rule {
  slug: string;
  /** Matched against the normalized Hebrew + English category text. */
  pattern: RegExp;
}

/**
 * Ordered rules (first match wins). Only existing seed category slugs are targeted.
 * Books & manuscripts come first so "imprints" / "דפוסי" are not mistaken for prints.
 */
export const CATEGORY_RULES: Rule[] = [
  {
    slug: "books-manuscripts",
    pattern:
      /(^| )(ספר|ספרי|ספרים|כתב|כתבי|מכתב|מכתבי|מכתבים|דפוס|דפוסי|דפוסים|מהדורות|מהדורה|הגדה|הגדות|תפלה|תפילה|תפילות|תפלות|סידור|מחזור|תנך|תלמוד|הלכה|קבלה|חסידות|שות|רמבם|ראשונים|מדרש|מגילות|עותקים|אינקונבולה|חיבורים|דרוש|פולמוס|book|books|seforim|sefarim|sifrey|sefer|manuscript|manuscripts|letter|letters|edition|editions|press|presses|imprints|haggadah|talmud|halacha|halachah|kabbalah|kabballa|chassidus|chassidiut|incunabula|prayers|prayer|responsa|medrash|megillos|tanach|rambam|rishonim|novellae|copies)( |$)/,
  },
  { slug: "judaica", pattern: /(^| )(יודאיקה|תשמישי|חפצי|judaica|artifacts|ritual)( |$)/ },
  { slug: "maps-prints", pattern: /(^| )(מפה|מפות|map|maps)( |$)/ },
  { slug: "coins-medals", pattern: /(^| )(מטבע|מטבעות|מדליה|מדליות|coin|coins|medal|medals)( |$)/ },
];

export function mapCategory(source: LangText | null, availableSlugs: ReadonlySet<string>): string | null {
  if (!source) return null;
  const text = normalizeCategoryKey(Object.values(source).filter(Boolean).join(" "));
  if (!text) return null;
  for (const rule of CATEGORY_RULES) if (availableSlugs.has(rule.slug) && rule.pattern.test(text)) return rule.slug;
  return null;
}
