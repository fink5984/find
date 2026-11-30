export const LOCALES = ["he", "en"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "he";

export function isLocale(value: string): value is Locale {
  return (LOCALES as readonly string[]).includes(value);
}

export const LOCALE_META: Record<Locale, { dir: "rtl" | "ltr"; intl: string; name: string }> = {
  he: { dir: "rtl", intl: "he-IL", name: "עברית" },
  en: { dir: "ltr", intl: "en-US", name: "English" },
};

export function otherLocale(locale: Locale): Locale {
  return locale === "he" ? "en" : "he";
}
