/**
 * In-memory harness for domain unit tests and the property tests: holds one lot snapshot and
 * applies LotEngine results to it, like the persistence layer does. Not used in production code.
 */
import { DEFAULT_SCHEDULE, type IncrementBand, IncrementSchedule } from "./increments.js";
import { type Eligibility, type EngineResult, type LotSnapshot, LotEngine, type NewBid } from "./lot-engine.js";
import type { BiddingRules } from "./rules.js";
import type { AuctionRunState, LotState } from "./state-machine.js";

export function testRules(overrides: Partial<BiddingRules> = {}): BiddingRules {
  return {
    id: "rules-1",
    version: 1,
    currency: "ILS",
    schedule: DEFAULT_SCHEDULE,
    minimumBidMinor: 0n,
    maxBidMinor: null,
    directBidsEnabled: true,
    proxyBidsEnabled: true,
    absenteeBidsEnabled: true,
    jumpBidsAllowed: true,
    offIncrementPolicy: "REJECT",
    advanceResolution: "IMMEDIATE",
    preBidCutoffAt: null,
    proxyReductionPolicy: "DISALLOW",
    proxyCancellationPolicy: "WHEN_NOT_LEADING",
    reserveVisibility: "SHOW_MET",
    approvalRequired: true,
    aggregateLimitPolicy: "MAX_COMMITMENT",
    defaultPerLotLimitMinor: null,
    reopenPolicy: "UNSOLD_ONLY",
    auctioneerOverridePolicy: "NONE",
    ...overrides,
  };
}

export function simpleSchedule(bands: [number, number | null, number][]): IncrementSchedule {
  return new IncrementSchedule(bands.map(([f, t, i]): IncrementBand => ({ fromMinor: BigInt(f), toMinor: t === null ? null : BigInt(t), incrementMinor: BigInt(i) })));
}

export const ELIGIBLE: Eligibility = { eligible: true, code: null, issue: null, aggregateLimit: null, perLotLimit: null };

export class LotHarness {
  snapshot: LotSnapshot;
  rules: BiddingRules;
  now = new Date("2026-12-01T10:00:00Z");
  eligibility = new Map<string, Eligibility>();
  allBids: NewBid[] = [];
  results: EngineResult[] = [];
  private counter = 0;

  constructor(opts: { rules?: BiddingRules; startingPrice?: bigint; reserve?: bigint | null; status?: LotState; auction?: AuctionRunState } = {}) {
    this.rules = opts.rules ?? testRules();
    this.snapshot = {
      lotId: "lot-1",
      lotNumber: "1",
      auctionId: "auction-1",
      houseId: "house-1",
      currency: "ILS",
      status: opts.status ?? "OPEN",
      auctionState: opts.auction ?? "OPEN",
      startingPriceMinor: opts.startingPrice ?? 10_000n,
      reserveMinor: opts.reserve ?? null,
      currentPriceMinor: null,
      leaderBidderId: null,
      leadingBidId: null,
      leadingBidSequence: null,
      bidCount: 0,
      sequence: 0n,
      publicSequence: 0n,
      stateVersion: 0n,
      reserveMet: opts.reserve === undefined || opts.reserve === null,
      outcome: null,
      closingStage: 0,
      instructions: [],
    };
  }

  engine(): LotEngine {
    return new LotEngine(this.snapshot, this.rules, {
      now: this.now,
      newId: () => `id-${++this.counter}`,
      eligibility: (b) => this.eligibility.get(b) ?? ELIGIBLE,
    });
  }

  run(fn: (e: LotEngine) => void): EngineResult {
    const e = this.engine();
    fn(e);
    const r = e.result();
    this.snapshot = r.state;
    this.allBids.push(...r.bids);
    this.results.push(r);
    return r;
  }

  bid(bidderId: string, amount: bigint | number, otherLotsCommitment = 0n): EngineResult {
    return this.run((e) => e.placeDirectBid({ bidderId, amount: BigInt(amount), source: "ONLINE", otherLotsCommitment }));
  }

  max(bidderId: string, max: bigint | number, kind: "MAXIMUM" | "FIXED" = "MAXIMUM", otherLotsCommitment = 0n): EngineResult {
    return this.run((e) => e.setMaximum({ bidderId, max: BigInt(max), kind, source: "ONLINE", otherLotsCommitment }));
  }

  get price(): bigint | null {
    return this.snapshot.currentPriceMinor;
  }

  get leader(): string | null {
    return this.snapshot.leaderBidderId;
  }

  maxOf(bidderId: string): bigint | null {
    return this.snapshot.instructions.find((i) => i.bidderId === bidderId)?.maxMinor ?? null;
  }
}
