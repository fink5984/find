/**
 * Client-side mirror of the engine's increment-schedule shape rules, for immediate feedback in
 * the editor. The API re-validates everything (the database also checks contiguity at commit).
 * Amounts are minor-unit strings handled as bigint — never JavaScript numbers.
 */
import type { IncrementBandDto } from "@find/contracts";

const MINOR = /^[0-9]{1,16}$/;

export function bandIssues(bands: IncrementBandDto[]): string[] {
  const issues: string[] = [];
  if (!bands.length) return ["EMPTY"];
  let prev = 0n;
  bands.forEach((b, i) => {
    if (!MINOR.test(b.fromMinor) || !MINOR.test(b.incrementMinor) || (b.toMinor !== null && !MINOR.test(b.toMinor))) {
      issues.push(`BAND_${i + 1}_INVALID_AMOUNT`);
      return;
    }
    const from = BigInt(b.fromMinor);
    const inc = BigInt(b.incrementMinor);
    if (from !== prev) issues.push(`BAND_${i + 1}_GAP_OR_OVERLAP`);
    if (inc <= 0n) issues.push(`BAND_${i + 1}_INCREMENT_NOT_POSITIVE`);
    const last = i === bands.length - 1;
    if (b.toMinor === null && !last) issues.push(`BAND_${i + 1}_OPEN_ENDED_NOT_LAST`);
    if (b.toMinor !== null) {
      const to = BigInt(b.toMinor);
      if (to <= from) issues.push(`BAND_${i + 1}_EMPTY_RANGE`);
      if (last) issues.push("LAST_BAND_MUST_BE_OPEN_ENDED");
      prev = to;
    }
  });
  return issues;
}

/** Next valid minimum bids after `startMinor` (the opening bid itself is the first rung). */
export function previewLadder(bands: IncrementBandDto[], startMinor: string, count = 8): string[] {
  if (bandIssues(bands).length || !MINOR.test(startMinor)) return [];
  const out: string[] = [];
  let v = BigInt(startMinor);
  for (let i = 0; i < count; i++) {
    out.push(v.toString());
    const band = bands.find((b) => BigInt(b.fromMinor) <= v && (b.toMinor === null || v < BigInt(b.toMinor)));
    if (!band) break;
    v += BigInt(band.incrementMinor);
  }
  return out;
}
