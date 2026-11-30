/**
 * Exact money for the auction engine. Amounts are integer minor units held as `bigint`;
 * JavaScript `number` is never used for money. The API accepts and returns minor units as
 * base-10 strings.
 */
import { SUPPORTED_CURRENCIES } from "@find/contracts";
import { reject } from "./rejection.js";

/**
 * Upper bound for any amount the engine accepts (10^15 minor units = 10^13 major units).
 * Far below the BIGINT limit (9.2·10^18) so sums over many lots and `x + increment` can never
 * overflow the database column; also a sanity cap against garbage input.
 */
export const MAX_MINOR = 1_000_000_000_000_000n;

/** ISO 4217 minor-unit exponents for the supported auction currencies. */
export const CURRENCY_EXPONENT: Readonly<Record<string, number>> = { ILS: 2, USD: 2, EUR: 2, GBP: 2 };

const MINOR_STRING = /^[0-9]{1,19}$/;

export function isSupportedCurrency(currency: string): boolean {
  return (SUPPORTED_CURRENCIES as readonly string[]).includes(currency);
}

/**
 * Parses a client-supplied minor-unit amount. Rejects (INVALID_AMOUNT): non-strings, signs,
 * decimals (sub-minor precision), exponents, whitespace, leading "+", zero, negative and
 * out-of-range values.
 */
export function parsePositiveMinor(value: unknown, field = "amountMinor"): bigint {
  if (typeof value !== "string") reject("INVALID_AMOUNT", "NOT_A_STRING", field);
  if (value.includes(".") || value.includes(",")) reject("INVALID_AMOUNT", "PRECISION", field);
  if (value.startsWith("-")) reject("INVALID_AMOUNT", "NEGATIVE", field);
  if (!MINOR_STRING.test(value)) reject("INVALID_AMOUNT", "FORMAT", field);
  const amount = BigInt(value);
  if (amount === 0n) reject("INVALID_AMOUNT", "ZERO", field);
  if (amount > MAX_MINOR) reject("INVALID_AMOUNT", "TOO_LARGE", field);
  return amount;
}

/** The bid currency must be exactly the single bidding currency of the sale (no conversion). */
export function assertCurrency(currency: unknown, auctionCurrency: string): void {
  if (typeof currency !== "string" || currency !== auctionCurrency) reject("INVALID_CURRENCY", "CURRENCY_MISMATCH", "currency");
}

export const maxOf = (a: bigint, b: bigint): bigint => (a > b ? a : b);
export const minOf = (a: bigint, b: bigint): bigint => (a < b ? a : b);
