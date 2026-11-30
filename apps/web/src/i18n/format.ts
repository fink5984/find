import { minorToDecimalString, type MoneyDto } from "@find/contracts";
import { LOCALE_META, type Locale } from "./config";

/**
 * Locale-aware formatting. Money is formatted from exact decimal strings (never floats);
 * dates are shown in the auction/house IANA timezone, not the server's or the browser's.
 */

const exponentCache = new Map<string, number>();

/** ISO 4217 minor-unit exponent as known to ICU (USD 2, JPY 0, KWD 3). */
export function currencyExponent(currency: string): number {
  let exp = exponentCache.get(currency);
  if (exp === undefined) {
    exp = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
    exponentCache.set(currency, exp);
  }
  return exp;
}

function moneyFormat(locale: Locale, currency: string): Intl.NumberFormat {
  return new Intl.NumberFormat(LOCALE_META[locale].intl, {
    style: "currency",
    currency,
    trailingZeroDisplay: "stripIfInteger",
  });
}

type DecimalString = `${number}`;

/**
 * Intl output for RTL locales embeds bidi control marks (e.g. U+200F before "6,000–8,000 ₪").
 * Amounts are rendered inside an LTR isolate (<bdi>, see @find/ui Amount); a leading RLM would
 * pull the digits into an RTL run and display ranges reversed ("8,000–6,000"). Strip them.
 */
const BIDI_MARKS = /[\u200e\u200f\u061c]/g;
function stripBidiMarks(text: string): string {
  return text.replace(BIDI_MARKS, "");
}

function toDecimal(m: MoneyDto): DecimalString {
  return minorToDecimalString(m.amountMinor, currencyExponent(m.currency)) as DecimalString;
}

export function formatMoney(m: MoneyDto, locale: Locale): string {
  return stripBidiMarks(moneyFormat(locale, m.currency).format(toDecimal(m)));
}

/** "₪1,500–2,000"; falls back to a single value when only one bound exists. */
export function formatEstimate(low: MoneyDto | null, high: MoneyDto | null, locale: Locale): string | null {
  if (low && high && low.currency === high.currency) {
    return stripBidiMarks(moneyFormat(locale, low.currency).formatRange(toDecimal(low), toDecimal(high)));
  }
  const single = low ?? high;
  return single ? formatMoney(single, locale) : null;
}

export function formatDateTime(iso: string, timeZone: string, locale: Locale): string {
  return new Intl.DateTimeFormat(LOCALE_META[locale].intl, {
    weekday: "short",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
    timeZoneName: "short",
  }).format(new Date(iso));
}

export function formatDate(iso: string, timeZone: string, locale: Locale): string {
  return new Intl.DateTimeFormat(LOCALE_META[locale].intl, { day: "numeric", month: "long", timeZone }).format(new Date(iso));
}

export function formatShortDateTime(iso: string, timeZone: string, locale: Locale): string {
  return new Intl.DateTimeFormat(LOCALE_META[locale].intl, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).format(new Date(iso));
}

export function regionName(countryCode: string | null, locale: Locale): string | null {
  if (!countryCode) return null;
  try {
    return new Intl.DisplayNames([LOCALE_META[locale].intl], { type: "region" }).of(countryCode) ?? countryCode;
  } catch {
    return countryCode;
  }
}

export function currencyName(currency: string, locale: Locale): string {
  try {
    return new Intl.DisplayNames([LOCALE_META[locale].intl], { type: "currency" }).of(currency) ?? currency;
  } catch {
    return currency;
  }
}
