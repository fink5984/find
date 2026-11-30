import { notFound } from "next/navigation";
import { getDictionary, isLocale, type Dictionary, type Locale } from "@/i18n";
import type { RawSearchParams } from "./search-params";

export type LocaleParams = Promise<{ locale: string }>;
export type SearchParamsPromise = Promise<RawSearchParams>;

/** Validates the [locale] segment; unknown locales render 404. */
export async function resolveLocale(params: Promise<{ locale: string }>): Promise<{ locale: Locale; t: Dictionary }> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return { locale, t: getDictionary(locale) };
}

/** Decodes a path segment; malformed escapes are passed through (the API will 404 them). */
export function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}
