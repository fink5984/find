/**
 * BidderLimitService — financial exposure of a bidder within one auction.
 *
 * Policy MAX_COMMITMENT (the only aggregate policy; NONE disables the aggregate check):
 *   commitment(lot) = max( maximum of the bidder's ACTIVE instruction on the lot,
 *                          current price if the bidder leads the lot )
 *   for lots still in play (PRE_BIDDING/OPEN/PAUSED/CLOSING), plus the hammer price of lots
 *   already SOLD to the bidder in this auction. Lots lost, passed, withdrawn or cancelled count 0.
 *   exposure = Σ commitment(lot).
 * Taking the max per lot (never the sum of bid + maximum) prevents double counting. Automatic bids
 * never exceed the instruction maximum, so only the bidder's OWN commands can raise its exposure —
 * which is why serialising each bidder's commands on its exposure row is sufficient.
 */
import { maxOf } from "./money.js";
import { reject } from "./rejection.js";

export interface LimitInput {
  /** Commitment on all OTHER lots of the auction (computed under the bidder's exposure lock). */
  otherLotsCommitment: bigint;
  /** Commitment on this lot after the command (max of new bid/maximum and existing maximum). */
  newLotCommitment: bigint;
  aggregateLimit: bigint | null;
  perLotLimit: bigint | null;
}

export function lotCommitment(activeMax: bigint | null, leadingPrice: bigint | null): bigint {
  return maxOf(activeMax ?? 0n, leadingPrice ?? 0n);
}

export function assertWithinLimits(input: LimitInput): void {
  if (input.perLotLimit !== null && input.newLotCommitment > input.perLotLimit) reject("BIDDING_LIMIT_EXCEEDED", "PER_LOT_LIMIT", "amountMinor");
  if (input.aggregateLimit !== null && input.otherLotsCommitment + input.newLotCommitment > input.aggregateLimit) reject("BIDDING_LIMIT_EXCEEDED", "AGGREGATE_LIMIT", "amountMinor");
}
