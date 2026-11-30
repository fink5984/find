/**
 * BidValidationService — pure checks of an amount against the lot's authoritative price state and
 * the active rules version. Called inside the command transaction after the lot is locked.
 */
import { MAX_MINOR } from "./money.js";
import { reject } from "./rejection.js";
import { type BiddingRules, nextMinimumBid } from "./rules.js";

export interface PriceState {
  currentPriceMinor: bigint | null;
  opening: bigint;
}

/** Direct bid of `amount` by a bidder who is NOT the current leader. */
export function validateDirectAmount(amount: bigint, state: PriceState, rules: BiddingRules): void {
  if (rules.maxBidMinor !== null && amount > rules.maxBidMinor) reject("INVALID_AMOUNT", "ABOVE_MAXIMUM_BID", "amountMinor");
  const minimum = nextMinimumBid(state.currentPriceMinor, state.opening, rules.schedule);
  if (amount < minimum) reject("BID_TOO_LOW", "BELOW_NEXT_MINIMUM", "amountMinor");
  if (!rules.jumpBidsAllowed && amount !== minimum) reject("INVALID_AMOUNT", "JUMP_BIDS_NOT_ALLOWED", "amountMinor");
  if (rules.offIncrementPolicy === "REJECT" && !rules.schedule.isOnLadder(amount, state.opening)) reject("INVALID_AMOUNT", "OFF_INCREMENT", "amountMinor");
}

/**
 * A new (or raised) maximum of a bidder. A non-leader's maximum must reach the next minimum bid
 * (otherwise it could never compete). The leader's new maximum must be above the current price.
 */
export function validateMaximum(max: bigint, state: PriceState, rules: BiddingRules, isLeader: boolean): void {
  if (max > MAX_MINOR) reject("INVALID_AMOUNT", "TOO_LARGE", "maxAmountMinor");
  if (rules.maxBidMinor !== null && max > rules.maxBidMinor) reject("INVALID_AMOUNT", "ABOVE_MAXIMUM_BID", "maxAmountMinor");
  if (isLeader && state.currentPriceMinor !== null) {
    if (max < state.currentPriceMinor) reject("BID_TOO_LOW", "BELOW_CURRENT_PRICE", "maxAmountMinor");
  } else {
    const minimum = nextMinimumBid(state.currentPriceMinor, state.opening, rules.schedule);
    if (max < minimum) reject("BID_TOO_LOW", "BELOW_NEXT_MINIMUM", "maxAmountMinor");
  }
  if (rules.offIncrementPolicy === "REJECT" && !rules.schedule.isOnLadder(max, state.opening)) reject("INVALID_AMOUNT", "OFF_INCREMENT", "maxAmountMinor");
}

/** Advance-bid cutoff, evaluated with the authoritative (database) clock. Cutoff is exclusive. */
export function assertBeforeCutoff(now: Date, cutoff: Date | null): void {
  if (cutoff !== null && now.getTime() >= cutoff.getTime()) reject("PRE_BID_CUTOFF_PASSED", "PRE_BID_CUTOFF_PASSED");
}
