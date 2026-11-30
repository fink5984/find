/**
 * Exact money helpers. Amounts are integer minor units carried as strings;
 * these helpers never round-trip through floating point.
 */

const INTEGER_STRING = /^-?[0-9]+$/;
const CURRENCY_CODE = /^[A-Z]{3}$/;

export function isMinorAmountString(value: string): boolean {
  return INTEGER_STRING.test(value);
}

export function isCurrencyCode(value: string): boolean {
  return CURRENCY_CODE.test(value);
}

/** Serialises a bigint minor amount for JSON. */
export function minorToString(amount: bigint): string {
  return amount.toString(10);
}

/**
 * Converts integer minor units to an exact decimal string.
 * `minorToDecimalString("150050", 2)` → `"1500.50"`.
 * `exponent` is the ISO 4217 minor-unit exponent (2 for USD/ILS/EUR, 0 for JPY, 3 for KWD).
 */
export function minorToDecimalString(amountMinor: string, exponent: number): string {
  if (!isMinorAmountString(amountMinor)) {
    throw new RangeError(`Invalid minor amount: ${amountMinor}`);
  }
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > 4) {
    throw new RangeError(`Invalid currency exponent: ${exponent}`);
  }
  const negative = amountMinor.startsWith("-");
  const digits = (negative ? amountMinor.slice(1) : amountMinor).replace(/^0+(?=\d)/, "");
  if (exponent === 0) return (negative ? "-" : "") + digits;
  const padded = digits.padStart(exponent + 1, "0");
  const whole = padded.slice(0, -exponent);
  const fraction = padded.slice(-exponent);
  return `${negative ? "-" : ""}${whole}.${fraction}`;
}

/** Whitespace, no-break space and bidi marks that may surround pasted amounts. */
const AMOUNT_NOISE = /[\s\u00A0\u200E\u200F]/g;
const AMOUNT_SHAPE = /^(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/;

/**
 * Parses a user-entered decimal amount ("1,250.50", "₪1250", "1250") into integer minor units
 * as a string, exactly (string arithmetic, no floats). Returns null when the text is not a valid
 * non-negative amount or has more significant fraction digits than the currency allows.
 */
export function parseDecimalToMinor(text: string, exponent: number): string | null {
  const cleaned = text
    .trim()
    .replace(AMOUNT_NOISE, "")
    .replace(/^[^0-9.,-]+|[^0-9.,]+$/g, "");
  if (!cleaned || cleaned.startsWith("-")) return null;
  // Thousands separators are commas; the decimal separator is a dot.
  if (!AMOUNT_SHAPE.test(cleaned)) return null;
  const [intPart = "0", fracPart = ""] = cleaned.replace(/,/g, "").split(".");
  if (fracPart.length > exponent && /[1-9]/.test(fracPart.slice(exponent))) return null;
  const frac = fracPart.slice(0, exponent).padEnd(exponent, "0");
  const digits = (intPart + frac).replace(/^0+(?=\d)/, "");
  if (digits.length > 15) return null; // > 10^13 major units is not a plausible lot price
  return digits;
}

/** Basis points → percent string, exact ("2500" → "25", "1750" → "17.5"). */
export function bpsToPercent(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const rest = Math.abs(bps % 100);
  return rest === 0 ? String(whole) : `${whole}.${String(rest).padStart(2, "0").replace(/0$/, "")}`;
}

/** Percent text ("17.5") → basis points (1750), exact; null when invalid or out of 0–100. */
export function percentToBps(text: string): number | null {
  const minor = parseDecimalToMinor(text.replace(/%/g, ""), 2);
  if (minor === null) return null;
  const bps = Number(minor);
  return bps <= 10000 ? bps : null;
}
