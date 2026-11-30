/**
 * ReservePriceService. The reserve is confidential: only "met / not met" may be published, and
 * only when the auction's rules allow it. The engine never raises a price to reach the reserve
 * and never fabricates bids.
 */
import type { ReserveStatus } from "@find/contracts";
import type { ReserveVisibility } from "./rules.js";

export function isReserveMet(reserveMinor: bigint | null, currentPriceMinor: bigint | null): boolean {
  if (reserveMinor === null || reserveMinor <= 0n) return true;
  return currentPriceMinor !== null && currentPriceMinor >= reserveMinor;
}

/** Public indicator (never the amount); null when the auction hides reserve status. */
export function publicReserveStatus(visibility: ReserveVisibility, reserveMinor: bigint | null, currentPriceMinor: bigint | null): ReserveStatus | null {
  if (visibility === "HIDDEN") return null;
  if (reserveMinor === null || reserveMinor <= 0n) return "NO_RESERVE";
  return isReserveMet(reserveMinor, currentPriceMinor) ? "MET" : "NOT_MET";
}

export type CloseDecision =
  | { outcome: "SOLD"; belowReserveOverride: boolean }
  | { outcome: "UNSOLD" }
  | { outcome: "RESERVE_NOT_MET" };

/**
 * Decides the result of CLOSE. Selling below the reserve requires an explicit, authorised and
 * audited override (`overrideAuthorized`); without it the lot is RESERVE_NOT_MET.
 */
export function decideClose(hasLeader: boolean, reserveMet: boolean, overrideRequested: boolean, overrideAuthorized: boolean): CloseDecision {
  if (!hasLeader) return { outcome: "UNSOLD" };
  if (reserveMet) return { outcome: "SOLD", belowReserveOverride: false };
  if (overrideRequested && overrideAuthorized) return { outcome: "SOLD", belowReserveOverride: true };
  return { outcome: "RESERVE_NOT_MET" };
}
