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

const formatCache = new Map<string, Intl.NumberFormat>();
function moneyFormat(locale: Locale, currency: string): Intl.NumberFormat {
  const key = `${locale}:${currency}`;
  let f = formatCache.get(key);
  if (!f) {
    f = new Intl.NumberFormat(LOCALE_META[locale].intl, {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      trailingZeroDisplay: "stripIfInteger",
    });
    formatCache.set(key, f);
  }
  return f;
}

type DecimalString = `${number}`;

function toDecimal(m: MoneyDto): DecimalString {
  return minorToDecimalString(m.amountMinor, currencyExponent(m.currency)) as DecimalString;
}

const NUMBER_PARTS: ReadonlySet<string> = new Set(["integer", "group", "decimal", "fraction"]);

/**
 * Phase 04.7 money style, identical in every locale and direction: the currency symbol leads the
 * figure ("$3,200", "₪1,500", "€980"); alphabetic codes keep a non-breaking space ("CHF 1,200").
 * Digits, grouping and decimals come from Intl for the locale. The result carries no bidi control
 * marks (Intl adds them for RTL locales): it is rendered inside an LTR isolate (<bdi>, see
 * @find/ui Amount), so it never reorders inside Hebrew text.
 */
function assemble(parts: Intl.NumberFormatPart[], withSymbol: boolean): string {
  let symbol = "";
  let sign = "";
  let digits = "";
  for (const p of parts) {
    if (p.type === "currency") symbol = p.value;
    else if (p.type === "minusSign") sign = "-";
    else if (NUMBER_PARTS.has(p.type)) digits += p.value;
  }
  if (!withSymbol) return `${sign}${digits}`;
  const gap = /^\p{L}{2,}$/u.test(symbol) ? " " : "";
  return `${sign}${symbol}${gap}${digits}`;
}

// Intl accepts exact decimal strings (Intl.NumberFormat v3); the DOM typings only declare number.
const parts = (m: MoneyDto, locale: Locale) => moneyFormat(locale, m.currency).formatToParts(toDecimal(m) as unknown as number);

export function formatMoney(m: MoneyDto, locale: Locale): string {
  return assemble(parts(m, locale), true);
}

/** Figure without the currency symbol (tables that state the currency in a header). */
export function formatAmount(m: MoneyDto, locale: Locale): string {
  return assemble(parts(m, locale), false);
}

/** "$1,500–2,000" (symbol once); falls back to a single value when only one bound exists. */
export function formatEstimate(low: MoneyDto | null, high: MoneyDto | null, locale: Locale): string | null {
  if (low && high && low.currency === high.currency) {
    if (low.amountMinor === high.amountMinor) return formatMoney(low, locale);
    return `${formatMoney(low, locale)}–${formatAmount(high, locale)}`;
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

/** "18 Nov 2026" — compact date with year (historical sales). */
export function formatDateYear(iso: string, timeZone: string, locale: Locale): string {
  return new Intl.DateTimeFormat(LOCALE_META[locale].intl, { day: "numeric", month: "short", year: "numeric", timeZone }).format(new Date(iso));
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
