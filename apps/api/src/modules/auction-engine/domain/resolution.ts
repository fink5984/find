/**
 * ProxyResolutionService — deterministic resolution of competing bids and maximum-bid
 * instructions on ONE lot, in a single step (no increment-by-increment simulation).
 *
 * Model
 * -----
 * Each eligible party on the lot is a *contender* with
 *   ceiling   — the highest amount the engine may bid for it: the max of an ACTIVE instruction,
 *               the amount of the direct bid it just submitted, or (for a leader without an
 *               instruction) its standing price;
 *   priority  — the authoritative lot sequence at which that ceiling was established
 *               (lower = earlier = wins ties). Client clocks are never used;
 *   floor     — an explicit amount the contender committed to in this command (direct bid or a
 *               FIXED advance bid): if it wins, the price is at least the floor.
 *
 * Algorithm
 * ---------
 *   W = contender with the highest ceiling (ties: lowest priority sequence)
 *   R = the best of the others (runner-up), if any
 *   LB = opening                 if there is no accepted price yet
 *        current price           if W already leads (the price never decreases)
 *        current price + incr.   if W takes the lead from someone else
 *   C  = R.ceiling               if R.ceiling == W.ceiling (tie, W wins on priority)
 *        min(W.ceiling, R.ceiling + increment(R.ceiling))   otherwise
 *   price = max(LB, W.floor, C)          — and price <= W.ceiling is asserted.
 *
 * Consequences (all tested): a lone maximum leaves the price at the opening bid; raising one's own
 * maximum never raises the price; the winner never pays more than its maximum; competing maximums
 * settle in one step at "runner-up ceiling + one increment" (capped at the winner's maximum);
 * equal maximums go to the earlier instruction; a direct bid equal to an existing maximum loses to
 * that earlier maximum. Every non-winning contender ends with ceiling <= price, i.e. it can no
 * longer compete and its instruction is EXHAUSTED.
 *
 * Recorded bids: the command's explicit direct bid (if any) is recorded by the caller. This
 * function returns the automatic bids that explain the outcome, at most two:
 *   1. the runner-up's final automatic bid at its ceiling, when that ceiling exceeds every amount
 *      already on record (it shows the competition the winner had to beat);
 *   2. the winner's bid at the resulting price, when the price is not already its standing bid.
 */
import { maxOf, minOf } from "./money.js";
import type { IncrementSchedule } from "./increments.js";

export interface Contender {
  bidderId: string;
  ceiling: bigint;
  priority: bigint;
  floor: bigint | null;
  /** Present when the ceiling comes from an instruction (automatic bids reference it). */
  instructionId: string | null;
  instructionKind: "MAXIMUM" | "FIXED" | null;
}

export interface ResolutionInput {
  currentPriceMinor: bigint | null;
  leaderBidderId: string | null;
  /** Bidder of the highest amount already recorded in this command (e.g. the direct bidder). */
  lastRecorded: { bidderId: string | null; amount: bigint } | null;
  opening: bigint;
  schedule: IncrementSchedule;
  contenders: readonly Contender[];
}

export interface RecordedBid {
  bidderId: string;
  amount: bigint;
  instructionId: string | null;
  /** FIXED advance bids are recorded as DIRECT bids that reference their instruction. */
  type: "AUTOMATIC" | "DIRECT";
}

export interface ResolutionResult {
  winner: Contender;
  runnerUp: Contender | null;
  price: bigint;
  bids: RecordedBid[];
  /** Contenders with an instruction that can no longer compete (ceiling <= price). */
  exhausted: Contender[];
  explanation: string[];
}

export class ResolutionInvariantError extends Error {
  constructor(message: string) {
    super(`RESOLUTION_INVARIANT: ${message}`);
    this.name = "ResolutionInvariantError";
  }
}

export function compareContenders(a: Contender, b: Contender): number {
  if (a.ceiling !== b.ceiling) return a.ceiling > b.ceiling ? -1 : 1;
  if (a.priority !== b.priority) return a.priority < b.priority ? -1 : 1;
  // Same priority can only happen for the same command; fall back to a stable, deterministic key.
  return a.bidderId < b.bidderId ? -1 : a.bidderId > b.bidderId ? 1 : 0;
}

export function resolve(input: ResolutionInput): ResolutionResult {
  if (input.contenders.length === 0) throw new ResolutionInvariantError("no contenders");
  const ids = new Set(input.contenders.map((c) => c.bidderId));
  if (ids.size !== input.contenders.length) throw new ResolutionInvariantError("duplicate contender");

  const sorted = [...input.contenders].sort(compareContenders);
  const winner = sorted[0]!;
  const runnerUp = sorted[1] ?? null;
  const explanation: string[] = [];

  let lowerBound: bigint;
  if (input.currentPriceMinor === null) {
    lowerBound = input.opening;
    explanation.push("no accepted price: lower bound is the opening bid");
  } else if (winner.bidderId === input.leaderBidderId) {
    lowerBound = input.currentPriceMinor;
    explanation.push("leader keeps the lead: price never decreases");
  } else {
    lowerBound = input.schedule.nextAbove(input.currentPriceMinor);
    explanation.push("lead changes: price must reach the next minimum bid");
  }

  let competitive = 0n;
  if (runnerUp) {
    if (runnerUp.ceiling === winner.ceiling) {
      competitive = runnerUp.ceiling;
      explanation.push("equal ceilings: earlier sequence wins at that amount");
    } else {
      competitive = minOf(winner.ceiling, runnerUp.ceiling + input.schedule.incrementAt(runnerUp.ceiling));
      explanation.push("winner beats the runner-up's ceiling by one increment (capped at its own ceiling)");
    }
  }

  const price = maxOf(maxOf(lowerBound, winner.floor ?? 0n), competitive);
  if (price > winner.ceiling) throw new ResolutionInvariantError("price above the winner's ceiling");
  if (price <= 0n) throw new ResolutionInvariantError("non-positive price");

  const exhausted = sorted.slice(1).filter((c) => {
    if (c.ceiling > price) throw new ResolutionInvariantError("a losing contender could still outbid the price");
    return c.instructionId !== null;
  });

  const bids: RecordedBid[] = [];
  let lastAmount = input.lastRecorded?.amount ?? input.currentPriceMinor ?? 0n;
  let lastBidder = input.lastRecorded?.bidderId ?? input.leaderBidderId;
  if (input.currentPriceMinor !== null && input.currentPriceMinor > lastAmount) {
    lastAmount = input.currentPriceMinor;
    lastBidder = input.leaderBidderId;
  }

  if (runnerUp && runnerUp.instructionId !== null && runnerUp.ceiling > lastAmount) {
    bids.push({ bidderId: runnerUp.bidderId, amount: runnerUp.ceiling, instructionId: runnerUp.instructionId, type: runnerUp.instructionKind === "FIXED" ? "DIRECT" : "AUTOMATIC" });
    lastAmount = runnerUp.ceiling;
    lastBidder = runnerUp.bidderId;
  }
  if (price > lastAmount || (price === lastAmount && lastBidder !== winner.bidderId)) {
    if (winner.instructionId === null) {
      // A contender without an instruction can only win with its own explicit bid, which the
      // caller already recorded; reaching here would mean the engine invented a bid.
      throw new ResolutionInvariantError("winner without instruction needs an automatic bid");
    }
    bids.push({ bidderId: winner.bidderId, amount: price, instructionId: winner.instructionId, type: winner.instructionKind === "FIXED" ? "DIRECT" : "AUTOMATIC" });
  }

  return { winner, runnerUp, price, bids, exhausted, explanation };
}
