/**
 * Package 04 live closing workflow in the engine itself: going once (BEGIN_CLOSING), going twice
 * (GOING_TWICE), a bid before authoritative closure interrupts the call, no bid after closure.
 */
import { describe, expect, it } from "vitest";
import { Rejection } from "./rejection.js";
import { ELIGIBLE, LotHarness } from "./test-harness.js";

function rejects(fn: () => unknown, code: string, issue?: string): void {
  let caught: unknown = null;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Rejection);
  expect((caught as Rejection).code).toBe(code);
  if (issue) expect((caught as Rejection).issue).toBe(issue);
}

function harness(reserve: bigint | null = null): LotHarness {
  const h = new LotHarness({ startingPrice: 10_000n, reserve });
  for (const b of ["A", "B", "F"]) h.eligibility.set(b, ELIGIBLE);
  return h;
}

describe("live closing call", () => {
  it("going once → going twice → sold, with public stage events", () => {
    const h = harness();
    h.bid("A", 10_000);
    const once = h.run((e) => e.transition("BEGIN_CLOSING"));
    expect(h.snapshot.status).toBe("CLOSING");
    expect(h.snapshot.closingStage).toBe(1);
    expect(once.events.map((e) => [e.type, e.publicPayload?.stage])).toEqual([["LotClosingStarted", 1]]);
    const twice = h.run((e) => e.transition("GOING_TWICE"));
    expect(h.snapshot.closingStage).toBe(2);
    expect(twice.events[0]!.type).toBe("LotClosingAdvanced");
    expect((twice.events[0]!.publicPayload!.lot as { closingStage: number }).closingStage).toBe(2);
    const sold = h.run((e) => e.transition("CLOSE"));
    expect(h.snapshot.status).toBe("SOLD");
    expect(h.snapshot.closingStage).toBe(0);
    expect(sold.award?.winnerBidderId).toBe("A");
  });

  it("GOING_TWICE requires going once first; not from OPEN", () => {
    const h = harness();
    h.bid("A", 10_000);
    rejects(() => h.run((e) => e.transition("GOING_TWICE")), "INVALID_STATE_TRANSITION");
    h.run((e) => e.transition("BEGIN_CLOSING"));
    h.run((e) => e.transition("GOING_TWICE"));
    rejects(() => h.run((e) => e.transition("GOING_TWICE")), "INVALID_STATE_TRANSITION", "LOT_CLOSING_STAGE_2_GOING_TWICE");
  });

  it("a bid accepted before closure interrupts the call and returns the lot to open bidding", () => {
    const h = harness();
    h.bid("A", 10_000);
    h.run((e) => e.transition("BEGIN_CLOSING"));
    h.run((e) => e.transition("GOING_TWICE"));
    const r = h.bid("B", 12_500);
    expect(r.events.map((e) => e.type)).toEqual(["LotClosingInterrupted", "BidAccepted", "LeadingBidderChanged"]);
    expect(r.events[0]!.publicPayload).toMatchObject({ interruptedStage: 2 });
    expect(h.snapshot.status).toBe("OPEN");
    expect(h.snapshot.closingStage).toBe(0);
    expect(h.leader).toBe("B");
    // The auctioneer must call it again: going twice is not available from OPEN.
    rejects(() => h.run((e) => e.transition("GOING_TWICE")), "INVALID_STATE_TRANSITION");
  });

  it("a floor bid competes with an online proxy under the same rules (no source priority)", () => {
    const h = harness();
    h.max("A", 20_000);
    const r = h.run((e) => e.placeDirectBid({ bidderId: "F", amount: 15_000n, source: "FLOOR", otherLotsCommitment: 0n }));
    expect(r.bids.map((b) => [b.bidderId, b.source, b.amountMinor])).toEqual([
      ["F", "FLOOR", 15_000n],
      ["A", "PROXY", 17_500n],
    ]);
    expect(h.leader).toBe("A");
  });

  it("no bid after authoritative closure, whatever the source", () => {
    const h = harness();
    h.bid("A", 10_000);
    h.run((e) => e.transition("BEGIN_CLOSING"));
    h.run((e) => e.transition("CLOSE"));
    rejects(() => h.run((e) => e.placeDirectBid({ bidderId: "F", amount: 20_000n, source: "FLOOR", otherLotsCommitment: 0n })), "LOT_CLOSED");
  });

  it("SELL below the reserve closes RESERVE_NOT_MET without an award", () => {
    const h = harness(50_000n);
    h.bid("A", 10_000);
    h.run((e) => e.transition("BEGIN_CLOSING"));
    h.run((e) => e.transition("GOING_TWICE"));
    const r = h.run((e) => e.transition("CLOSE"));
    expect(h.snapshot.status).toBe("UNSOLD");
    expect(h.snapshot.outcome).toBe("RESERVE_NOT_MET");
    expect(r.award).toBeNull();
  });

  it("pausing during the call clears the stage", () => {
    const h = harness();
    h.bid("A", 10_000);
    h.run((e) => e.transition("BEGIN_CLOSING"));
    h.run((e) => e.transition("PAUSE"));
    expect(h.snapshot.closingStage).toBe(0);
    h.run((e) => e.transition("RESUME"));
    expect(h.snapshot.status).toBe("OPEN");
  });
});
