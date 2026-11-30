/**
 * Versioned auction bidding rules (the supported policy set — deliberately no scripting).
 * See docs/BIDDING_RULES.md for the meaning of every policy and its default.
 */
import { IncrementSchedule } from "./increments.js";

export type OffIncrementPolicy = "REJECT" | "ACCEPT";
export type AdvanceResolution = "IMMEDIATE" | "AT_OPEN";
export type ProxyReductionPolicy = "DISALLOW" | "ALLOW_ABOVE_PRICE";
export type ProxyCancellationPolicy = "DISALLOW" | "WHEN_NOT_LEADING";
export type ReserveVisibility = "HIDDEN" | "SHOW_MET";
export type AggregateLimitPolicy = "NONE" | "MAX_COMMITMENT";
export type ReopenPolicy = "DISALLOW" | "UNSOLD_ONLY";
export type AuctioneerOverridePolicy = "NONE" | "RESERVE_OVERRIDE_WITH_AUTHORIZATION";

export interface BiddingRules {
  id: string;
  version: number;
  currency: string;
  schedule: IncrementSchedule;
  minimumBidMinor: bigint;
  maxBidMinor: bigint | null;
  directBidsEnabled: boolean;
  proxyBidsEnabled: boolean;
  absenteeBidsEnabled: boolean;
  jumpBidsAllowed: boolean;
  offIncrementPolicy: OffIncrementPolicy;
  advanceResolution: AdvanceResolution;
  preBidCutoffAt: Date | null;
  proxyReductionPolicy: ProxyReductionPolicy;
  proxyCancellationPolicy: ProxyCancellationPolicy;
  reserveVisibility: ReserveVisibility;
  approvalRequired: boolean;
  aggregateLimitPolicy: AggregateLimitPolicy;
  defaultPerLotLimitMinor: bigint | null;
  reopenPolicy: ReopenPolicy;
  auctioneerOverridePolicy: AuctioneerOverridePolicy;
}

/** Fields of a rules version, without identity (what a staff member edits). */
export type RulesPolicy = Omit<BiddingRules, "id" | "version" | "schedule"> & { scheduleId: string; schedule: IncrementSchedule };

/**
 * Changes that are PROHIBITED once bidding has started (first accepted bid or instruction):
 * they would change the meaning of commitments bidders already made.
 */
const LOCKED_AFTER_BIDDING: readonly (keyof RulesPolicy)[] = [
  "currency",
  "scheduleId",
  "minimumBidMinor",
  "offIncrementPolicy",
  "advanceResolution",
  "proxyReductionPolicy",
  "aggregateLimitPolicy",
];

/**
 * Returns the names of the policy fields whose change is prohibited after bidding began.
 * Permitted changes (e.g. closing absentee bidding, tightening the per-bid cap for new commands,
 * hiding reserve status) create a new audited version and apply to commands accepted after it.
 */
export function prohibitedChanges(previous: RulesPolicy, next: RulesPolicy, biddingStarted: boolean): string[] {
  if (!biddingStarted) return [];
  const out: string[] = [];
  for (const key of LOCKED_AFTER_BIDDING) {
    const a = previous[key];
    const b = next[key];
    const same = typeof a === "bigint" || typeof b === "bigint" ? a === b : JSON.stringify(a) === JSON.stringify(b);
    if (!same) out.push(String(key));
  }
  // Re-enabling approval-free bidding after it was required would admit unapproved bidders
  // mid-sale; tightening (false → true) is allowed.
  if (previous.approvalRequired && !next.approvalRequired) out.push("approvalRequired");
  return out;
}

/** Opening bid: the first valid amount when no bid has been accepted. Never 0. */
export function openingBid(startingPriceMinor: bigint, rules: Pick<BiddingRules, "minimumBidMinor" | "schedule">): bigint {
  const base = startingPriceMinor > rules.minimumBidMinor ? startingPriceMinor : rules.minimumBidMinor;
  // A zero opening is not a bid: the first bid is then the first increment.
  return base > 0n ? base : rules.schedule.incrementAt(0n);
}

/** Next valid minimum bid for a lot (opening when there is no accepted price). */
export function nextMinimumBid(currentPriceMinor: bigint | null, opening: bigint, schedule: IncrementSchedule): bigint {
  return currentPriceMinor === null ? opening : schedule.nextAbove(currentPriceMinor);
}
