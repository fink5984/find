import { describe, expect, it } from "vitest";
import { eligibilityFrom } from "./eligibility.js";
import { assertWithinLimits } from "./exposure.js";
import { DEFAULT_SCHEDULE, IncrementSchedule, InvalidScheduleError } from "./increments.js";
import { assertCurrency, MAX_MINOR, parsePositiveMinor } from "./money.js";
import { Rejection } from "./rejection.js";
import { decideClose, isReserveMet, publicReserveStatus } from "./reserve.js";
import { resolve } from "./resolution.js";
import { nextMinimumBid, openingBid, prohibitedChanges, type RulesPolicy } from "./rules.js";
import { assertLotTransition, biddingPhase } from "./state-machine.js";
import { ELIGIBLE, LotHarness, simpleSchedule, testRules } from "./test-harness.js";

/** Asserts that `fn` throws a Rejection with the given code (and optional issue). */
function rejects(fn: () => unknown, code: string, issue?: string): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(Rejection);
    expect((error as Rejection).code).toBe(code);
    if (issue) expect((error as Rejection).issue).toBe(issue);
    return;
  }
  throw new Error(`expected rejection ${code}`);
}

/* ====================================================================================== */
describe("money", () => {
  it("parses positive integer minor units exactly and rejects everything else", () => {
    expect(parsePositiveMinor("12500")).toBe(12_500n);
    expect(parsePositiveMinor("1000000000000000")).toBe(MAX_MINOR);
    rejects(() => parsePositiveMinor("0"), "INVALID_AMOUNT", "ZERO");
    rejects(() => parsePositiveMinor("-100"), "INVALID_AMOUNT", "NEGATIVE");
    rejects(() => parsePositiveMinor("100.5"), "INVALID_AMOUNT", "PRECISION");
    rejects(() => parsePositiveMinor("1,000"), "INVALID_AMOUNT", "PRECISION");
    rejects(() => parsePositiveMinor("1e5"), "INVALID_AMOUNT", "FORMAT");
    rejects(() => parsePositiveMinor(" 100"), "INVALID_AMOUNT", "FORMAT");
    rejects(() => parsePositiveMinor("+100"), "INVALID_AMOUNT", "FORMAT");
    rejects(() => parsePositiveMinor(100 as unknown), "INVALID_AMOUNT", "NOT_A_STRING");
    rejects(() => parsePositiveMinor("1000000000000001"), "INVALID_AMOUNT", "TOO_LARGE");
    rejects(() => parsePositiveMinor("99999999999999999999"), "INVALID_AMOUNT", "FORMAT");
  });

  it("requires the exact auction currency (no conversion)", () => {
    expect(() => assertCurrency("ILS", "ILS")).not.toThrow();
    rejects(() => assertCurrency("USD", "ILS"), "INVALID_CURRENCY");
    rejects(() => assertCurrency("ils", "ILS"), "INVALID_CURRENCY");
    rejects(() => assertCurrency(undefined, "ILS"), "INVALID_CURRENCY");
  });
});

/* ====================================================================================== */
describe("increment schedule", () => {
  const s = simpleSchedule([
    [0, 100, 10],
    [100, 500, 25],
    [500, 1000, 50],
    [1000, null, 100],
  ]);

  it("uses inclusive lower and exclusive upper bounds (boundary belongs to the higher band)", () => {
    expect(s.incrementAt(0n)).toBe(10n);
    expect(s.incrementAt(99n)).toBe(10n);
    expect(s.incrementAt(100n)).toBe(25n);
    expect(s.incrementAt(499n)).toBe(25n);
    expect(s.incrementAt(500n)).toBe(50n);
    expect(s.incrementAt(999n)).toBe(50n);
    expect(s.incrementAt(1000n)).toBe(100n);
    expect(s.incrementAt(10n ** 14n)).toBe(100n); // open-ended last band
    expect(s.nextAbove(90n)).toBe(100n);
    expect(s.nextAbove(95n)).toBe(105n);
    expect(s.nextAbove(100n)).toBe(125n);
    expect(s.nextAbove(475n)).toBe(500n);
    expect(s.nextAbove(990n)).toBe(1040n);
  });

  it("rejects gaps, overlaps, non-positive increments and bad open ends", () => {
    const bad = (bands: [number, number | null, number][], issue: RegExp) => expect(() => simpleSchedule(bands)).toThrow(issue);
    bad([], /EMPTY/);
    bad([[10, null, 5]], /MUST_START_AT_ZERO/);
    bad([[0, 100, 10], [110, null, 5]], /GAP_OR_OVERLAP/);
    bad([[0, 100, 10], [90, null, 5]], /GAP_OR_OVERLAP/);
    bad([[0, 100, 0], [100, null, 5]], /NON_POSITIVE/);
    bad([[0, 100, -5], [100, null, 5]], /NON_POSITIVE/);
    bad([[0, 100, 10], [100, 200, 5]], /LAST_BAND_MUST_BE_OPEN_ENDED/);
    bad([[0, null, 10], [100, null, 5]], /ONLY_LAST_BAND/);
    expect(() => new IncrementSchedule([{ fromMinor: 0n, toMinor: null, incrementMinor: 1n }])).not.toThrow();
    expect(new InvalidScheduleError("X").message).toContain("INVALID_INCREMENT_SCHEDULE");
  });

  it("knows the ladder from an opening price across band boundaries", () => {
    // opening 90: 90, 100, 125, …, 475, 500, 550, …
    expect(s.isOnLadder(90n, 90n)).toBe(true);
    expect(s.isOnLadder(100n, 90n)).toBe(true);
    expect(s.isOnLadder(110n, 90n)).toBe(false);
    expect(s.isOnLadder(125n, 90n)).toBe(true);
    expect(s.isOnLadder(500n, 90n)).toBe(true);
    expect(s.isOnLadder(525n, 90n)).toBe(false);
    expect(s.isOnLadder(550n, 90n)).toBe(true);
    expect(s.isOnLadder(1000n, 90n)).toBe(true);
    expect(s.isOnLadder(1100n, 90n)).toBe(true);
    expect(s.isOnLadder(80n, 90n)).toBe(false);
    // opening 95 (off the 0-based grid): 95, 105 (crosses 100 → 25 steps from 105), 130, …
    expect(s.isOnLadder(105n, 95n)).toBe(true);
    expect(s.isOnLadder(130n, 95n)).toBe(true);
    expect(s.isOnLadder(125n, 95n)).toBe(false);
    expect(s.ceilToLadder(126n, 95n)).toBe(130n);
    expect(s.ceilToLadder(96n, 95n)).toBe(105n);
    // brute force agreement on a long range
    let p = 90n;
    const ladder = new Set<bigint>();
    while (p < 3000n) {
      ladder.add(p);
      p = s.nextAbove(p);
    }
    for (let x = 90n; x < 3000n; x++) expect(s.isOnLadder(x, 90n)).toBe(ladder.has(x));
  });

  it("builds from the package-02 start-point table and has a valid default", () => {
    const t = IncrementSchedule.fromStartPoints([
      { fromMinor: 0n, incrementMinor: 1000n },
      { fromMinor: 100000n, incrementMinor: 5000n },
    ]);
    expect(t.bands).toEqual([
      { fromMinor: 0n, toMinor: 100000n, incrementMinor: 1000n },
      { fromMinor: 100000n, toMinor: null, incrementMinor: 5000n },
    ]);
    expect(IncrementSchedule.fromStartPoints([])).toBe(DEFAULT_SCHEDULE);
  });
});

/* ====================================================================================== */
describe("opening price", () => {
  it("first valid bid is the opening price (no increment added) and never zero", () => {
    const rules = testRules();
    expect(openingBid(10_000n, rules)).toBe(10_000n);
    expect(openingBid(0n, rules)).toBe(1_000n); // zero opening → first increment
    expect(openingBid(5_000n, testRules({ minimumBidMinor: 20_000n }))).toBe(20_000n);
    expect(nextMinimumBid(null, 10_000n, DEFAULT_SCHEDULE)).toBe(10_000n);
    expect(nextMinimumBid(10_000n, 10_000n, DEFAULT_SCHEDULE)).toBe(12_500n);
  });

  it("first bid exactly equal to the opening price is accepted", () => {
    const h = new LotHarness();
    const r = h.bid("A", 10_000);
    expect(h.price).toBe(10_000n);
    expect(h.leader).toBe("A");
    expect(r.bids).toHaveLength(1);
    expect(r.events.map((e) => e.type)).toEqual(["BidAccepted", "LeadingBidderChanged"]);
  });

  it("first bid below the opening price is rejected", () => {
    const h = new LotHarness();
    rejects(() => h.bid("A", 9_000), "BID_TOO_LOW");
    expect(h.price).toBeNull();
  });

  it("first jump bid follows the configured policy", () => {
    const h = new LotHarness();
    h.bid("A", 15_000); // on the ladder 10000 → 12500 → 15000
    expect(h.price).toBe(15_000n);
    const strict = new LotHarness({ rules: testRules({ jumpBidsAllowed: false }) });
    rejects(() => strict.bid("A", 15_000), "INVALID_AMOUNT", "JUMP_BIDS_NOT_ALLOWED");
    strict.bid("A", 10_000);
    expect(strict.price).toBe(10_000n);
  });
});

/* ====================================================================================== */
describe("direct bidding", () => {
  it("accepts a valid bid, rejects below minimum, off-increment and above the per-bid cap", () => {
    const h = new LotHarness({ rules: testRules({ maxBidMinor: 1_000_000n }) });
    h.bid("A", 10_000);
    rejects(() => h.bid("B", 11_000), "BID_TOO_LOW");
    rejects(() => h.bid("B", 13_000), "INVALID_AMOUNT", "OFF_INCREMENT");
    rejects(() => h.bid("B", 2_000_000), "INVALID_AMOUNT", "ABOVE_MAXIMUM_BID");
    h.bid("B", 12_500);
    expect(h.leader).toBe("B");
    expect(h.snapshot.bidCount).toBe(2);
  });

  it("accepts off-increment bids when the policy allows", () => {
    const h = new LotHarness({ rules: testRules({ offIncrementPolicy: "ACCEPT" }) });
    h.bid("A", 10_000);
    h.bid("B", 13_000);
    expect(h.price).toBe(13_000n);
    expect(h.engine().nextMinimum()).toBe(15_500n);
  });

  it("the leader cannot bid against itself", () => {
    const h = new LotHarness();
    h.bid("A", 10_000);
    rejects(() => h.bid("A", 12_500), "ALREADY_LEADING");
  });

  it("rejects bids after closing, on paused/queued lots and while the auction is paused", () => {
    const h = new LotHarness();
    h.bid("A", 10_000);
    h.run((e) => e.transition("CLOSE"));
    expect(h.snapshot.status).toBe("SOLD");
    rejects(() => h.bid("B", 12_500), "LOT_CLOSED");
    rejects(() => biddingPhase("OPEN", "PAUSED"), "LOT_NOT_OPEN");
    rejects(() => biddingPhase("OPEN", "QUEUED"), "LOT_NOT_OPEN");
    rejects(() => biddingPhase("PAUSED", "OPEN"), "AUCTION_PAUSED");
    rejects(() => biddingPhase("UPCOMING", "QUEUED"), "AUCTION_NOT_OPEN");
    rejects(() => biddingPhase("PRE_BIDDING", "OPEN"), "AUCTION_NOT_OPEN");
    expect(biddingPhase("OPEN", "CLOSING")).toBe("LIVE");
    expect(biddingPhase("PRE_BIDDING", "PRE_BIDDING")).toBe("ADVANCE");
  });

  it("checks stale prices: a bid computed from an old price is too low", () => {
    const h = new LotHarness();
    h.bid("A", 10_000);
    h.bid("B", 12_500);
    rejects(() => h.bid("C", 12_500), "BID_TOO_LOW");
  });
});

/* ====================================================================================== */
describe("proxy (maximum) bidding", () => {
  it("one maximum without competition opens at the opening price and stays there", () => {
    const h = new LotHarness();
    const r = h.max("A", 100_000);
    expect(h.price).toBe(10_000n);
    expect(h.leader).toBe("A");
    expect(r.bids).toEqual([expect.objectContaining({ bidderId: "A", amountMinor: 10_000n, bidType: "AUTOMATIC" })]);
    // The maximum is private: no public event payload contains it.
    for (const e of r.events) if (e.publicPayload) expect(JSON.stringify(e.publicPayload)).not.toContain("100000");
  });

  it("two competing maximums settle in one step at runner-up + one increment", () => {
    const h = new LotHarness();
    h.max("A", 30_000);
    const r = h.max("B", 50_000);
    // A's last effort 30000 is shown, then B at 30000 + 2500.
    expect(r.bids.map((b) => [b.bidderId, b.amountMinor])).toEqual([
      ["A", 30_000n],
      ["B", 32_500n],
    ]);
    expect(h.price).toBe(32_500n);
    expect(h.leader).toBe("B");
    expect(h.maxOf("A")).toBeNull(); // exhausted
    expect(h.maxOf("B")).toBe(50_000n);
  });

  it("the earlier maximum keeps the lead against a lower later maximum", () => {
    const h = new LotHarness();
    h.max("A", 50_000);
    const r = h.max("B", 30_000);
    expect(r.bids.map((b) => [b.bidderId, b.amountMinor])).toEqual([
      ["B", 30_000n],
      ["A", 32_500n],
    ]);
    expect(h.leader).toBe("A");
    expect(h.price).toBe(32_500n);
  });

  it("three or more competing maximums (one command each)", () => {
    const h = new LotHarness();
    h.max("A", 20_000);
    h.max("B", 40_000);
    h.max("C", 35_000);
    expect(h.leader).toBe("B");
    expect(h.price).toBe(37_500n);
    h.max("D", 60_000);
    expect(h.leader).toBe("D");
    expect(h.price).toBe(42_500n); // B's ceiling 40000 + increment 2500
  });

  it("equal maximums: the earlier instruction wins at that amount", () => {
    const h = new LotHarness();
    h.max("A", 40_000);
    const r = h.max("B", 40_000);
    expect(h.leader).toBe("A");
    expect(h.price).toBe(40_000n);
    expect(r.bids.map((b) => [b.bidderId, b.amountMinor])).toEqual([
      ["B", 40_000n],
      ["A", 40_000n],
    ]);
  });

  it("rejects a maximum below the current minimum", () => {
    const h = new LotHarness();
    h.bid("A", 20_000);
    rejects(() => h.max("B", 20_000), "BID_TOO_LOW");
    rejects(() => h.max("B", 10_000), "BID_TOO_LOW");
  });

  it("raising one's own maximum without competition does not raise the price", () => {
    const h = new LotHarness();
    h.max("A", 30_000);
    const v = h.snapshot.publicSequence;
    const r = h.max("A", 80_000);
    expect(h.price).toBe(10_000n);
    expect(r.bids).toHaveLength(0);
    expect(h.snapshot.publicSequence).toBe(v); // nothing public happened
    rejects(() => h.max("A", 80_000), "INSTRUCTION_CHANGE_NOT_ALLOWED", "UNCHANGED");
    rejects(() => h.max("A", 50_000), "INSTRUCTION_CHANGE_NOT_ALLOWED", "REDUCTION_NOT_ALLOWED");
  });

  it("raising a maximum moves its tie-break priority to the raise", () => {
    const h = new LotHarness();
    h.max("A", 30_000);
    h.max("B", 40_000); // B leads at 32500
    h.max("A", 50_000); // A retakes at 42500
    expect(h.leader).toBe("A");
    h.max("B", 50_000); // B's 50000 was established after A's 50000 → A keeps it
    expect(h.leader).toBe("A");
    expect(h.price).toBe(50_000n);
  });

  it("a direct bid against an existing maximum is answered automatically", () => {
    const h = new LotHarness();
    h.max("A", 50_000);
    const r = h.bid("B", 20_000);
    expect(r.bids.map((b) => [b.bidderId, b.amountMinor, b.bidType])).toEqual([
      ["B", 20_000n, "DIRECT"],
      ["A", 22_500n, "AUTOMATIC"],
    ]);
    expect(h.leader).toBe("A");
  });

  it("a direct bid equal to an existing maximum loses to the earlier maximum", () => {
    const h = new LotHarness();
    h.max("A", 50_000);
    h.bid("B", 50_000);
    expect(h.leader).toBe("A");
    expect(h.price).toBe(50_000n);
    rejects(() => h.bid("B", 50_000), "BID_TOO_LOW");
    h.bid("B", 55_000);
    expect(h.leader).toBe("B");
    expect(h.price).toBe(55_000n);
  });

  it("maximum at an increment boundary and the band above it", () => {
    const h = new LotHarness();
    h.max("A", 50_000); // boundary between the 2500 and 5000 bands
    h.max("B", 100_000);
    expect(h.price).toBe(55_000n); // 50000 + increment at 50000 (5000)
  });

  it("maximums not aligned with the schedule follow the off-increment policy", () => {
    const h = new LotHarness();
    rejects(() => h.max("A", 31_000), "INVALID_AMOUNT", "OFF_INCREMENT");
    const loose = new LotHarness({ rules: testRules({ offIncrementPolicy: "ACCEPT" }) });
    loose.max("A", 31_000);
    loose.max("B", 32_000);
    // 31000 + 2500 = 33500 would exceed B's maximum: capped at 32000.
    expect(loose.leader).toBe("B");
    expect(loose.price).toBe(32_000n);
  });

  it("no self-competition and the leader's own direct bid is refused", () => {
    const h = new LotHarness();
    h.max("A", 50_000);
    rejects(() => h.bid("A", 12_500), "ALREADY_LEADING");
    expect(h.price).toBe(10_000n);
  });

  it("a non-leader may bid above its own maximum; the old maximum is retired", () => {
    const h = new LotHarness();
    h.max("A", 50_000); // A leads at 10000
    h.max("B", 20_000); // B exhausted at 20000, A leads at 22500
    expect(h.maxOf("B")).toBeNull();
    h.bid("B", 60_000);
    expect(h.leader).toBe("B");
    expect(h.price).toBe(60_000n);
  });

  it("cancellation: allowed when not leading, refused while leading", () => {
    const h = new LotHarness();
    h.max("A", 50_000);
    rejects(() => h.run((e) => e.cancelMaximum({ bidderId: "A" })), "INSTRUCTION_CHANGE_NOT_ALLOWED", "LEADING");
    rejects(() => h.run((e) => e.cancelMaximum({ bidderId: "Z" })), "INSTRUCTION_NOT_FOUND");
  });

  it("instructions of suspended bidders stop executing; their accepted bids stand", () => {
    const h = new LotHarness();
    h.max("A", 50_000);
    h.eligibility.set("A", { ...ELIGIBLE, eligible: false, code: "BIDDER_SUSPENDED", issue: "SUSPENDED" });
    const r = h.bid("B", 12_500);
    expect(h.leader).toBe("B");
    expect(h.price).toBe(12_500n);
    expect(r.events.map((e) => e.type)).toContain("ProxyInstructionSuspended");
    rejects(() => h.max("A", 60_000), "BIDDER_SUSPENDED");
  });
});

/* ====================================================================================== */
describe("property: no accepted price ever exceeds the payer's authorization", () => {
  /** Deterministic PRNG so failures are reproducible. */
  function rng(seed: number) {
    let x = seed >>> 0;
    return () => {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      return (x >>> 0) / 0x1_0000_0000;
    };
  }

  it("random command sequences keep every invariant (800 runs)", { timeout: 60_000 }, () => {
    for (let run = 0; run < 800; run++) {
      const rand = rng(run + 1);
      const loose = rand() < 0.3;
      const h = new LotHarness({ rules: testRules({ offIncrementPolicy: loose ? "ACCEPT" : "REJECT" }), startingPrice: BigInt(1000 * Math.floor(1 + rand() * 30)) });
      const ceilings = new Map<string, bigint>(); // highest amount each bidder ever authorised
      let lastPrice = 0n;
      for (let step = 0; step < 25; step++) {
        const bidder = `B${Math.floor(rand() * 5)}`;
        const e = h.engine();
        const base = h.price ?? e.opening;
        const amount = loose ? base + BigInt(Math.floor(rand() * 40_000)) : h.rules.schedule.ceilToLadder(base + BigInt(Math.floor(rand() * 40_000)), e.opening);
        try {
          if (rand() < 0.5) h.bid(bidder, amount);
          else h.max(bidder, amount);
          ceilings.set(bidder, (ceilings.get(bidder) ?? 0n) > amount ? ceilings.get(bidder)! : amount);
        } catch (error) {
          if (!(error instanceof Rejection)) throw error;
          continue;
        }
        const price = h.price!;
        expect(price >= lastPrice).toBe(true); // price never decreases
        lastPrice = price;
        expect(price <= ceilings.get(h.leader!)!).toBe(true); // never above the leader's authorization
        // Only the leader may hold an active instruction able to compete.
        for (const inst of h.snapshot.instructions) if (inst.bidderId !== h.leader) expect(inst.maxMinor <= price).toBe(true);
        if (!loose) expect(h.rules.schedule.isOnLadder(price, e.opening)).toBe(true);
      }
      // Every recorded bid stays within its bidder's authorization; sequences strictly increase.
      let seq = 0n;
      for (const b of h.allBids) {
        expect(b.amountMinor <= ceilings.get(b.bidderId)!).toBe(true);
        expect(b.lotSequence > seq).toBe(true);
        seq = b.lotSequence;
      }
    }
  });

  it("matches an independent ladder walk for two competing maximums (3000 runs)", { timeout: 60_000 }, () => {
    // Reference rule, computed by walking the price ladder (independent of the resolver's
    // arithmetic): the higher maximum wins at the first ladder point strictly above the lower
    // maximum, capped at its own maximum; equal maximums go to the earlier one at that amount.
    const rand = rng(42);
    let compared = 0;
    for (let run = 0; run < 3000; run++) {
      const h = new LotHarness({ startingPrice: 10_000n });
      const opening = h.engine().opening;
      const pick = () => h.rules.schedule.ceilToLadder(opening + BigInt(Math.floor(rand() * 200_000)), opening);
      const a = pick();
      const b = rand() < 0.1 ? a : pick();
      h.max("A", a);
      try {
        h.max("B", b);
      } catch (error) {
        expect((error as Rejection).code).toBe("BID_TOO_LOW"); // B below the next minimum
        expect(b < h.rules.schedule.nextAbove(opening)).toBe(true);
        continue;
      }
      const ladder: bigint[] = [];
      for (let p = opening; p <= 400_000n; p = h.rules.schedule.nextAbove(p)) ladder.push(p);
      const lo = a < b ? a : b;
      const winner = a >= b ? "A" : "B"; // equal → A (earlier)
      const winnerMax = winner === "A" ? a : b;
      const above = ladder.find((p) => p > lo)!;
      const expected = a === b ? a : above < winnerMax ? above : winnerMax;
      expect([h.leader, h.price]).toEqual([winner, expected]);
      compared++;
    }
    expect(compared).toBeGreaterThan(2500);
  });
});

/* ====================================================================================== */
describe("resolution (pure)", () => {
  it("never charges the winner more than its ceiling and explains the outcome", () => {
    const r = resolve({
      currentPriceMinor: null,
      leaderBidderId: null,
      lastRecorded: null,
      opening: 10_000n,
      schedule: DEFAULT_SCHEDULE,
      contenders: [
        { bidderId: "A", ceiling: 30_000n, priority: 1n, floor: null, instructionId: "a", instructionKind: "MAXIMUM" },
        { bidderId: "B", ceiling: 31_000n, priority: 2n, floor: null, instructionId: "b", instructionKind: "MAXIMUM" },
        { bidderId: "C", ceiling: 15_000n, priority: 0n, floor: null, instructionId: "c", instructionKind: "MAXIMUM" },
      ],
    });
    expect(r.winner.bidderId).toBe("B");
    expect(r.price).toBe(31_000n); // capped
    expect(r.exhausted.map((c) => c.bidderId).sort()).toEqual(["A", "C"]);
    expect(r.explanation.length).toBeGreaterThan(0);
  });
});

/* ====================================================================================== */
describe("absentee / advance bidding", () => {
  it("accepts advance bids before the cutoff and rejects at/after it (server clock)", () => {
    const cutoff = new Date("2026-12-01T10:00:00Z");
    const h = new LotHarness({ status: "PRE_BIDDING", auction: "PRE_BIDDING", rules: testRules({ preBidCutoffAt: cutoff }) });
    h.now = new Date(cutoff.getTime() - 1);
    h.bid("A", 10_000);
    expect(h.allBids[0]!.source).toBe("ABSENTEE");
    h.now = new Date(cutoff.getTime()); // exactly at the cutoff
    rejects(() => h.bid("B", 12_500), "PRE_BID_CUTOFF_PASSED");
    h.now = new Date(cutoff.getTime() + 60_000);
    rejects(() => h.max("B", 50_000), "PRE_BID_CUTOFF_PASSED");
  });

  it("AT_OPEN: advance instructions stay private and are resolved exactly once when the lot opens", () => {
    const h = new LotHarness({ status: "PRE_BIDDING", auction: "OPEN", rules: testRules({ advanceResolution: "AT_OPEN" }) });
    h.max("A", 30_000);
    h.bid("B", 25_000); // stored as a FIXED advance bid
    h.max("C", 45_000);
    expect(h.price).toBeNull();
    expect(h.snapshot.publicSequence).toBe(0n); // nothing public yet
    expect(h.snapshot.instructions.map((i) => i.kind).sort()).toEqual(["FIXED", "MAXIMUM", "MAXIMUM"]);
    const r = h.run((e) => e.transition("OPEN"));
    expect(h.leader).toBe("C");
    expect(h.price).toBe(32_500n);
    expect(r.events[0]!.type).toBe("LotOpened");
    // Opening twice is impossible: the status change makes the transition unrepeatable.
    rejects(() => h.run((e) => e.transition("OPEN")), "INVALID_STATE_TRANSITION");
  });

  it("AT_OPEN: equal advance bids go to the earlier one; a lone FIXED bid executes at its amount", () => {
    const h = new LotHarness({ status: "PRE_BIDDING", auction: "OPEN", rules: testRules({ advanceResolution: "AT_OPEN" }) });
    h.bid("A", 20_000);
    h.bid("B", 20_000);
    h.run((e) => e.transition("OPEN"));
    expect([h.leader, h.price]).toEqual(["A", 20_000n]);
    const solo = new LotHarness({ status: "PRE_BIDDING", auction: "OPEN", rules: testRules({ advanceResolution: "AT_OPEN" }) });
    solo.bid("A", 15_000);
    solo.run((e) => e.transition("OPEN"));
    expect([solo.leader, solo.price]).toEqual(["A", 15_000n]);
    expect(solo.allBids[0]!.bidType).toBe("DIRECT");
  });

  it("AT_OPEN: advance instructions can be updated or cancelled before the lot opens", () => {
    const h = new LotHarness({ status: "PRE_BIDDING", auction: "PRE_BIDDING", rules: testRules({ advanceResolution: "AT_OPEN" }) });
    h.max("A", 30_000);
    h.max("A", 20_000); // reduction allowed while deferred
    h.run((e) => e.cancelMaximum({ bidderId: "A" }));
    expect(h.snapshot.instructions).toHaveLength(0);
  });

  it("rejects advance bids when absentee bidding is disabled", () => {
    const h = new LotHarness({ status: "PRE_BIDDING", auction: "PRE_BIDDING", rules: testRules({ absenteeBidsEnabled: false }) });
    rejects(() => h.bid("A", 10_000), "BID_TYPE_NOT_ALLOWED");
  });
});

/* ====================================================================================== */
describe("reserve price", () => {
  it("reserve reached / not reached and its public indicator never contains the amount", () => {
    expect(isReserveMet(null, null)).toBe(true);
    expect(isReserveMet(50_000n, 49_999n)).toBe(false);
    expect(isReserveMet(50_000n, 50_000n)).toBe(true);
    expect(publicReserveStatus("SHOW_MET", 50_000n, 10_000n)).toBe("NOT_MET");
    expect(publicReserveStatus("SHOW_MET", null, 10_000n)).toBe("NO_RESERVE");
    expect(publicReserveStatus("HIDDEN", 50_000n, 60_000n)).toBeNull();
  });

  it("closing below the reserve is RESERVE_NOT_MET, never an automatic sale", () => {
    const h = new LotHarness({ reserve: 50_000n });
    h.bid("A", 40_000);
    const r = h.run((e) => e.transition("CLOSE"));
    expect(h.snapshot.status).toBe("UNSOLD");
    expect(h.snapshot.outcome).toBe("RESERVE_NOT_MET");
    expect(r.award).toBeNull();
    for (const e of r.events) expect(JSON.stringify(e.publicPayload ?? {})).not.toContain("50000");
  });

  it("reserve reached produces SOLD with an award; the engine never raises the price to the reserve", () => {
    const h = new LotHarness({ reserve: 50_000n });
    h.max("A", 100_000); // alone: stays at the opening price, not at the reserve
    expect(h.price).toBe(10_000n);
    const changes = h.bid("B", 50_000);
    expect(changes.events.map((e) => e.type)).toContain("ReserveConditionChanged");
    expect(h.price).toBe(55_000n);
    const r = h.run((e) => e.transition("CLOSE"));
    expect(h.snapshot.status).toBe("SOLD");
    expect(r.award).toMatchObject({ winnerBidderId: "A", hammerMinor: 55_000n, belowReserveOverride: false });
  });

  it("an override sells below reserve only when authorised", () => {
    expect(decideClose(true, false, true, false)).toEqual({ outcome: "RESERVE_NOT_MET" });
    expect(decideClose(true, false, true, true)).toEqual({ outcome: "SOLD", belowReserveOverride: true });
    expect(decideClose(false, false, true, true)).toEqual({ outcome: "UNSOLD" });
  });

  it("hidden reserve visibility reports RESERVE_NOT_MET publicly as UNSOLD", () => {
    const h = new LotHarness({ reserve: 50_000n, rules: testRules({ reserveVisibility: "HIDDEN" }) });
    h.bid("A", 40_000);
    const r = h.run((e) => e.transition("CLOSE"));
    const sold = r.events.find((e) => e.type === "LotUnsold")!;
    expect((sold.publicPayload!.lot as { outcome: string }).outcome).toBe("UNSOLD");
    expect(sold.privatePayload.outcome).toBe("RESERVE_NOT_MET");
  });
});

/* ====================================================================================== */
describe("bidder approval and limits", () => {
  const reg = (status: "PENDING" | "APPROVED" | "SUSPENDED" | "REVOKED" | "DECLINED" | "WITHDRAWN", limit: bigint | null = null) => ({ status, biddingLimitMinor: limit, perLotLimitMinor: null });

  it("maps registration status to eligibility", () => {
    const e = (approvalRequired: boolean, r: ReturnType<typeof reg> | null, extra: Partial<{ userActive: boolean; emailVerified: boolean }> = {}) => eligibilityFrom({ approvalRequired, userActive: true, emailVerified: true, registration: r, ...extra });
    expect(e(true, reg("APPROVED")).eligible).toBe(true);
    expect(e(true, reg("PENDING"))).toMatchObject({ eligible: false, code: "BIDDER_NOT_APPROVED", issue: "PENDING" });
    expect(e(true, reg("SUSPENDED"))).toMatchObject({ eligible: false, code: "BIDDER_SUSPENDED" });
    expect(e(true, reg("REVOKED"))).toMatchObject({ eligible: false, code: "BIDDER_NOT_APPROVED", issue: "REVOKED" });
    expect(e(true, null)).toMatchObject({ eligible: false, issue: "NOT_REGISTERED" });
    expect(e(false, null).eligible).toBe(true);
    expect(e(false, reg("SUSPENDED")).eligible).toBe(false);
    expect(e(false, reg("REVOKED")).eligible).toBe(false);
    expect(e(true, reg("APPROVED"), { emailVerified: false })).toMatchObject({ eligible: false, issue: "EMAIL_NOT_VERIFIED" });
    expect(e(true, reg("APPROVED"), { userActive: false })).toMatchObject({ eligible: false, code: "BIDDER_SUSPENDED" });
    expect(e(true, reg("APPROVED", 5_000n)).aggregateLimit).toBe(5_000n);
  });

  it("pending and suspended bidders are rejected by the engine", () => {
    const h = new LotHarness();
    h.eligibility.set("P", eligibilityFrom({ approvalRequired: true, userActive: true, emailVerified: true, registration: reg("PENDING") }));
    h.eligibility.set("S", eligibilityFrom({ approvalRequired: true, userActive: true, emailVerified: true, registration: reg("SUSPENDED") }));
    rejects(() => h.bid("P", 10_000), "BIDDER_NOT_APPROVED");
    rejects(() => h.max("S", 50_000), "BIDDER_SUSPENDED");
  });

  it("per-lot and aggregate limits (commitment = max of maximum and leading amount, never their sum)", () => {
    expect(() => assertWithinLimits({ otherLotsCommitment: 0n, newLotCommitment: 100n, aggregateLimit: 100n, perLotLimit: null })).not.toThrow();
    rejects(() => assertWithinLimits({ otherLotsCommitment: 1n, newLotCommitment: 100n, aggregateLimit: 100n, perLotLimit: null }), "BIDDING_LIMIT_EXCEEDED", "AGGREGATE_LIMIT");
    rejects(() => assertWithinLimits({ otherLotsCommitment: 0n, newLotCommitment: 101n, aggregateLimit: null, perLotLimit: 100n }), "BIDDING_LIMIT_EXCEEDED", "PER_LOT_LIMIT");
    const h = new LotHarness();
    h.eligibility.set("A", { ...ELIGIBLE, perLotLimit: 30_000n, aggregateLimit: 100_000n });
    rejects(() => h.max("A", 32_500), "BIDDING_LIMIT_EXCEEDED", "PER_LOT_LIMIT");
    h.max("A", 30_000);
    // Aggregate: 30000 already committed on other lots, limit 50000.
    const g = new LotHarness();
    g.eligibility.set("B", { ...ELIGIBLE, aggregateLimit: 50_000n });
    rejects(() => g.bid("B", 22_500, 30_000n), "BIDDING_LIMIT_EXCEEDED", "AGGREGATE_LIMIT");
    g.bid("B", 20_000, 30_000n);
    expect(g.leader).toBe("B");
    // A direct bid below the bidder's own maximum does not add to the commitment (max, not sum).
    const m = new LotHarness();
    m.eligibility.set("C", { ...ELIGIBLE, aggregateLimit: 40_000n });
    m.bid("X", 10_000);
    m.eligibility.set("C", { ...ELIGIBLE, aggregateLimit: 40_000n });
    m.max("C", 40_000);
    expect(m.leader).toBe("C");
  });
});

/* ====================================================================================== */
describe("lot state transitions", () => {
  it("open → pause → resume → closing → close", () => {
    const h = new LotHarness({ status: "QUEUED" });
    h.run((e) => e.transition("OPEN"));
    h.run((e) => e.transition("PAUSE"));
    rejects(() => h.bid("A", 10_000), "LOT_NOT_OPEN");
    h.run((e) => e.transition("RESUME"));
    h.bid("A", 10_000);
    h.run((e) => e.transition("BEGIN_CLOSING"));
    h.bid("B", 12_500); // bids are still accepted while closing ("fair warning")
    h.run((e) => e.transition("CLOSE"));
    expect([h.snapshot.status, h.leader]).toEqual(["SOLD", "B"]);
  });

  it("pass, withdraw, cancel and reopen rules", () => {
    const pass = new LotHarness();
    pass.bid("A", 10_000);
    pass.run((e) => e.transition("PASS"));
    expect([pass.snapshot.status, pass.snapshot.outcome]).toEqual(["UNSOLD", "UNSOLD"]);
    pass.run((e) => e.transition("REOPEN"));
    expect(pass.snapshot.status).toBe("OPEN");
    pass.bid("B", 12_500);
    pass.run((e) => e.transition("CLOSE"));
    rejects(() => pass.run((e) => e.transition("REOPEN")), "INVALID_STATE_TRANSITION"); // never reopen SOLD
    const noReopen = new LotHarness({ rules: testRules({ reopenPolicy: "DISALLOW" }) });
    noReopen.run((e) => e.transition("PASS"));
    rejects(() => noReopen.run((e) => e.transition("REOPEN")), "INVALID_STATE_TRANSITION");
    const w = new LotHarness({ status: "PRE_BIDDING", auction: "PRE_BIDDING" });
    w.max("A", 30_000);
    const r = w.run((e) => e.transition("WITHDRAW"));
    expect(w.snapshot.status).toBe("WITHDRAWN");
    expect(r.instructionOps).toContainEqual(expect.objectContaining({ status: "CLOSED" }));
    rejects(() => w.run((e) => e.transition("OPEN")), "INVALID_STATE_TRANSITION");
  });

  it("invalid transitions are rejected (state and auction state)", () => {
    rejects(() => assertLotTransition("CLOSE", "QUEUED", "OPEN"), "INVALID_STATE_TRANSITION");
    rejects(() => assertLotTransition("OPEN", "QUEUED", "PRE_BIDDING"), "INVALID_STATE_TRANSITION");
    rejects(() => assertLotTransition("RESUME", "OPEN", "OPEN"), "INVALID_STATE_TRANSITION");
    rejects(() => assertLotTransition("PAUSE", "SOLD", "OPEN"), "INVALID_STATE_TRANSITION");
    expect(assertLotTransition("CLOSE", "CLOSING", "OPEN")).toBe("OUTCOME");
  });

  it("closing without any bid is UNSOLD", () => {
    const h = new LotHarness();
    const r = h.run((e) => e.transition("CLOSE"));
    expect([h.snapshot.status, h.snapshot.outcome, r.award]).toEqual(["UNSOLD", "UNSOLD", null]);
  });
});

/* ====================================================================================== */
describe("corrections", () => {
  it("voiding the leading bid restores the previous valid state and reactivates exhausted maximums", () => {
    const h = new LotHarness();
    h.max("A", 30_000); // A 10000
    h.bid("B", 35_000); // B wins with a direct bid, A exhausted
    expect(h.leader).toBe("B");
    const a = h.results[0]!.instructionOps.find((o) => o.op === "create")!;
    const voided = h.allBids.find((b) => b.bidderId === "B")!;
    const remaining = h.allBids.filter((b) => b !== voided);
    h.run((e) => e.voidBid({ id: voided.id, lotSequence: voided.lotSequence, bidderId: "B" }, remaining, [{ id: a.id, bidderId: "A", maxMinor: 30_000n, kind: "MAXIMUM", source: "ONLINE", prioritySequence: 1n, version: 2 }], "Bid placed in error"));
    expect([h.leader, h.price]).toEqual(["A", 10_000n]);
    expect(h.maxOf("A")).toBe(30_000n);
  });
});

/* ====================================================================================== */
describe("rules versioning", () => {
  const base = (): RulesPolicy => {
    const r = testRules();
    const { id: _id, version: _v, ...rest } = r;
    return { ...rest, scheduleId: "s1" };
  };

  it("allows any change before bidding and only safe changes after", () => {
    const next = { ...base(), minimumBidMinor: 5_000n, scheduleId: "s2", absenteeBidsEnabled: false };
    expect(prohibitedChanges(base(), next, false)).toEqual([]);
    expect(prohibitedChanges(base(), next, true).sort()).toEqual(["minimumBidMinor", "scheduleId"]);
    expect(prohibitedChanges(base(), { ...base(), approvalRequired: false }, true)).toEqual(["approvalRequired"]);
    expect(prohibitedChanges({ ...base(), approvalRequired: false }, base(), true)).toEqual([]);
  });
});
