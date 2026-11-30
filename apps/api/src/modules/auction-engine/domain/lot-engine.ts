/**
 * LotEngine — the pure, deterministic aggregate for ONE lot (BidAcceptanceService +
 * LotStateService + reserve/award decisions). It never touches the database, clocks or the
 * network: the application layer loads an authoritative snapshot under the lot lock, runs exactly
 * one command against it and persists the returned plan (bids, instruction changes, events, new
 * state, award) in the same transaction.
 *
 * Every event receives the next lot sequence; public events also receive the next public
 * sequence (contiguous, so public clients can detect gaps). The state version increases once per
 * command that changes anything.
 */
import type { BidSource, LotEngineCommand, LotOutcome, MoneyDto, ReserveStatus } from "@find/contracts";
import { assertWithinLimits, lotCommitment } from "./exposure.js";
import { maxOf } from "./money.js";
import { reject } from "./rejection.js";
import { decideClose, isReserveMet, publicReserveStatus } from "./reserve.js";
import { type Contender, resolve } from "./resolution.js";
import { type BiddingRules, nextMinimumBid, openingBid } from "./rules.js";
import { type AuctionRunState, assertLotTransition, type BidPhase, biddingPhase, FINAL_LOT_STATES, type LotState } from "./state-machine.js";
import { assertBeforeCutoff, validateDirectAmount, validateMaximum } from "./validation.js";

export interface InstructionState {
  id: string;
  bidderId: string;
  maxMinor: bigint;
  kind: "MAXIMUM" | "FIXED";
  source: BidSource;
  prioritySequence: bigint;
  version: number;
}

export interface LotSnapshot {
  lotId: string;
  lotNumber: string;
  auctionId: string;
  houseId: string;
  currency: string;
  status: LotState;
  auctionState: AuctionRunState;
  startingPriceMinor: bigint;
  reserveMinor: bigint | null;
  currentPriceMinor: bigint | null;
  leaderBidderId: string | null;
  leadingBidId: string | null;
  /** Lot sequence of the leading bid (its tie-break priority when the leader has no instruction). */
  leadingBidSequence: bigint | null;
  bidCount: number;
  sequence: bigint;
  publicSequence: bigint;
  stateVersion: bigint;
  reserveMet: boolean;
  outcome: LotOutcome | null;
  /** Live closing call while CLOSING: 1 = going once, 2 = going twice; 0 otherwise. */
  closingStage: number;
  /** ACTIVE instructions only. */
  instructions: InstructionState[];
}

export interface Eligibility {
  eligible: boolean;
  code: "BIDDER_NOT_APPROVED" | "BIDDER_SUSPENDED" | null;
  issue: string | null;
  aggregateLimit: bigint | null;
  perLotLimit: bigint | null;
}

export interface EngineContext {
  now: Date;
  newId: () => string;
  eligibility: (bidderId: string) => Eligibility;
}

export interface NewBid {
  id: string;
  bidderId: string;
  amountMinor: bigint;
  bidType: "DIRECT" | "AUTOMATIC";
  source: BidSource;
  lotSequence: bigint;
  instructionId: string | null;
}

export type InstructionOp =
  | { op: "create"; id: string; bidderId: string; maxMinor: bigint; kind: "MAXIMUM" | "FIXED"; source: BidSource; prioritySequence: bigint }
  | { op: "update"; id: string; expectedVersion: number; maxMinor?: bigint; prioritySequence?: bigint; status?: "ACTIVE" | "EXHAUSTED" | "CANCELLED" | "WON" | "LOST" | "CLOSED"; endedSequence?: bigint | null };

export interface HistoryRow {
  instructionId: string;
  action: "CREATED" | "INCREASED" | "DECREASED" | "CANCELLED" | "EXHAUSTED" | "WON" | "LOST" | "CLOSED" | "REACTIVATED";
  previousMaxMinor: bigint | null;
  newMaxMinor: bigint | null;
  statusAfter: "ACTIVE" | "EXHAUSTED" | "CANCELLED" | "WON" | "LOST" | "CLOSED";
  lotSequence: bigint;
}

export interface NewEvent {
  id: string;
  type: string;
  sequence: bigint;
  publicSequence: bigint | null;
  visibility: "PUBLIC" | "PRIVATE";
  subjectBidderId: string | null;
  publicPayload: Record<string, unknown> | null;
  privatePayload: Record<string, unknown>;
}

export interface AwardPlan {
  id: string;
  winnerBidderId: string;
  winningBidId: string;
  hammerMinor: bigint;
  closureEventId: string;
  belowReserveOverride: boolean;
}

export interface PublicLotView {
  status: LotState;
  currentPrice: MoneyDto | null;
  nextMinimumBid: MoneyDto | null;
  bidCount: number;
  reserveStatus: ReserveStatus | null;
  outcome: LotOutcome | null;
  hammerPrice: MoneyDto | null;
  closingStage: number;
}

export interface EngineResult {
  before: LotSnapshot;
  state: LotSnapshot;
  changed: boolean;
  bids: NewBid[];
  instructionOps: InstructionOp[];
  history: HistoryRow[];
  events: NewEvent[];
  award: AwardPlan | null;
  /** Bidders whose commitment on this lot may have increased (limits re-checked by the caller). */
  commitmentRaised: Set<string>;
  explanation: string[];
}

const money = (amount: bigint, currency: string): MoneyDto => ({ amountMinor: amount.toString(), currency });

export class LotEngine {
  private readonly s: LotSnapshot;
  private readonly before: LotSnapshot;
  private readonly bids: NewBid[] = [];
  private readonly ops: InstructionOp[] = [];
  private readonly history: HistoryRow[] = [];
  private readonly events: NewEvent[] = [];
  private award: AwardPlan | null = null;
  private readonly raised = new Set<string>();
  private readonly explanation: string[] = [];
  private changed = false;

  constructor(
    snapshot: LotSnapshot,
    private readonly rules: BiddingRules,
    private readonly ctx: EngineContext,
  ) {
    this.before = cloneSnapshot(snapshot);
    this.s = cloneSnapshot(snapshot);
  }

  /* ------------------------------------------------------------------ */
  /* Derived values                                                      */
  /* ------------------------------------------------------------------ */

  get opening(): bigint {
    return openingBid(this.s.startingPriceMinor, this.rules);
  }

  nextMinimum(): bigint {
    return nextMinimumBid(this.s.currentPriceMinor, this.opening, this.rules.schedule);
  }

  acceptingBids(): boolean {
    return (this.s.status === "OPEN" || this.s.status === "CLOSING") && this.s.auctionState === "OPEN";
  }

  acceptingAdvanceBids(): boolean {
    if (this.s.status !== "PRE_BIDDING" || !this.rules.absenteeBidsEnabled) return false;
    if (this.s.auctionState !== "PRE_BIDDING" && this.s.auctionState !== "OPEN") return false;
    return this.rules.preBidCutoffAt === null || this.ctx.now.getTime() < this.rules.preBidCutoffAt.getTime();
  }

  publicView(): PublicLotView {
    const c = this.s.currency;
    const biddable = this.acceptingBids() || this.acceptingAdvanceBids();
    return {
      status: this.s.status,
      currentPrice: this.s.currentPriceMinor === null ? null : money(this.s.currentPriceMinor, c),
      nextMinimumBid: biddable ? money(this.nextMinimum(), c) : null,
      bidCount: this.s.bidCount,
      reserveStatus: publicReserveStatus(this.rules.reserveVisibility, this.s.reserveMinor, this.s.currentPriceMinor),
      outcome: this.s.outcome === "RESERVE_NOT_MET" && this.rules.reserveVisibility === "HIDDEN" ? "UNSOLD" : this.s.outcome,
      hammerPrice: this.s.status === "SOLD" && this.s.currentPriceMinor !== null ? money(this.s.currentPriceMinor, c) : null,
      closingStage: this.s.status === "CLOSING" ? this.s.closingStage : 0,
    };
  }

  result(): EngineResult {
    // One state version per command that changed anything; every event of the command carries it.
    if (this.changed) this.s.stateVersion = this.before.stateVersion + 1n;
    return {
      before: this.before,
      state: this.s,
      changed: this.changed,
      bids: this.bids,
      instructionOps: this.ops,
      history: this.history,
      events: this.events,
      award: this.award,
      commitmentRaised: this.raised,
      explanation: this.explanation,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Bidder commands                                                     */
  /* ------------------------------------------------------------------ */

  /**
   * Direct bid (online, absentee during advance bidding, or — in package 04 — floor/phone).
   * In advance bidding with AT_OPEN resolution the bid is stored as a private FIXED instruction
   * executed when the lot opens.
   */
  placeDirectBid(cmd: { bidderId: string; amount: bigint; source: BidSource; otherLotsCommitment: bigint }): void {
    const phase = this.phaseFor("DIRECT");
    this.assertSubmitterEligible(cmd.bidderId);
    if (phase === "ADVANCE" && this.rules.advanceResolution === "AT_OPEN") {
      this.setMaximum({ bidderId: cmd.bidderId, max: cmd.amount, kind: "FIXED", source: "ABSENTEE", otherLotsCommitment: cmd.otherLotsCommitment });
      return;
    }
    if (cmd.bidderId === this.s.leaderBidderId) reject("ALREADY_LEADING", "ALREADY_LEADING", "amountMinor");
    validateDirectAmount(cmd.amount, { currentPriceMinor: this.s.currentPriceMinor, opening: this.opening }, this.rules);

    const own = this.instructionOf(cmd.bidderId);
    const elig = this.ctx.eligibility(cmd.bidderId);
    assertWithinLimits({
      otherLotsCommitment: cmd.otherLotsCommitment,
      newLotCommitment: lotCommitment(own?.maxMinor ?? null, cmd.amount),
      aggregateLimit: this.rules.aggregateLimitPolicy === "MAX_COMMITMENT" ? elig.aggregateLimit : null,
      perLotLimit: elig.perLotLimit ?? this.rules.defaultPerLotLimitMinor,
    });
    this.raised.add(cmd.bidderId);

    const source: BidSource = phase === "ADVANCE" ? "ABSENTEE" : cmd.source;
    // Resolution starts from the state BEFORE this command; the direct bid is recorded first so it
    // gets its own (earlier) sequence and appears in the history before any automatic response.
    const base = this.baseState();
    const direct = this.recordBid({ bidderId: cmd.bidderId, amount: cmd.amount, type: "DIRECT", source, instructionId: null });

    // The bidder's own maximum, if higher, keeps working above its explicit bid.
    let contender: Contender;
    if (own && own.maxMinor > cmd.amount) {
      contender = { bidderId: cmd.bidderId, ceiling: own.maxMinor, priority: own.prioritySequence, floor: cmd.amount, instructionId: own.id, instructionKind: own.kind };
    } else {
      if (own) this.endInstruction(own, "EXHAUSTED", direct.lotSequence);
      contender = { bidderId: cmd.bidderId, ceiling: cmd.amount, priority: direct.lotSequence, floor: cmd.amount, instructionId: null, instructionKind: null };
    }
    this.compete([contender], { bidderId: cmd.bidderId, amount: cmd.amount }, direct.lotSequence, base);
  }

  /** Create, raise or (where the rules allow) lower a private maximum (or a FIXED advance bid). */
  setMaximum(cmd: { bidderId: string; max: bigint; kind: "MAXIMUM" | "FIXED"; source: BidSource; otherLotsCommitment: bigint }): void {
    const phase = this.phaseFor(cmd.kind === "FIXED" ? "FIXED" : "MAXIMUM");
    this.assertSubmitterEligible(cmd.bidderId);
    const deferred = phase === "ADVANCE" && this.rules.advanceResolution === "AT_OPEN";
    if (cmd.kind === "FIXED" && !deferred) reject("BID_TYPE_NOT_ALLOWED", "FIXED_ONLY_FOR_DEFERRED_ADVANCE_BIDS");

    const isLeader = cmd.bidderId === this.s.leaderBidderId;
    validateMaximum(cmd.max, { currentPriceMinor: this.s.currentPriceMinor, opening: this.opening }, this.rules, isLeader);

    const own = this.instructionOf(cmd.bidderId);
    if (own && own.kind !== cmd.kind && !deferred) reject("INSTRUCTION_CHANGE_NOT_ALLOWED", "KIND_CHANGE");
    if (own && own.maxMinor === cmd.max && own.kind === cmd.kind) reject("INSTRUCTION_CHANGE_NOT_ALLOWED", "UNCHANGED", "maxAmountMinor");
    if (own && cmd.max < own.maxMinor) {
      if (this.rules.proxyReductionPolicy === "DISALLOW" && !deferred) reject("INSTRUCTION_CHANGE_NOT_ALLOWED", "REDUCTION_NOT_ALLOWED", "maxAmountMinor");
    }

    const elig = this.ctx.eligibility(cmd.bidderId);
    assertWithinLimits({
      otherLotsCommitment: cmd.otherLotsCommitment,
      newLotCommitment: lotCommitment(cmd.max, isLeader ? this.s.currentPriceMinor : null),
      aggregateLimit: this.rules.aggregateLimitPolicy === "MAX_COMMITMENT" ? elig.aggregateLimit : null,
      perLotLimit: elig.perLotLimit ?? this.rules.defaultPerLotLimitMinor,
    });
    this.raised.add(cmd.bidderId);

    let instruction: InstructionState;
    if (!own) {
      const ev = this.emit(deferred ? "AbsenteeInstructionCreated" : "ProxyInstructionCreated", "PRIVATE", cmd.bidderId, { kind: cmd.kind, source: cmd.source, phase }, { maxMinor: cmd.max.toString() });
      instruction = { id: this.ctx.newId(), bidderId: cmd.bidderId, maxMinor: cmd.max, kind: cmd.kind, source: phase === "ADVANCE" ? "ABSENTEE" : cmd.source, prioritySequence: ev.sequence, version: 1 };
      this.s.instructions.push(instruction);
      this.ops.push({ op: "create", id: instruction.id, bidderId: instruction.bidderId, maxMinor: instruction.maxMinor, kind: instruction.kind, source: instruction.source, prioritySequence: instruction.prioritySequence });
      this.history.push({ instructionId: instruction.id, action: "CREATED", previousMaxMinor: null, newMaxMinor: cmd.max, statusAfter: "ACTIVE", lotSequence: ev.sequence });
      ev.privatePayload.instructionId = instruction.id;
    } else {
      const increased = cmd.max > own.maxMinor;
      const ev = this.emit("ProxyInstructionUpdated", "PRIVATE", cmd.bidderId, { kind: cmd.kind, change: increased ? "INCREASED" : "DECREASED", phase }, { instructionId: own.id, previousMaxMinor: own.maxMinor.toString(), maxMinor: cmd.max.toString() });
      const previous = own.maxMinor;
      own.maxMinor = cmd.max;
      own.kind = cmd.kind;
      // Raising a maximum establishes the higher amount NOW: its tie-break priority becomes this
      // command's sequence. Lowering keeps the original priority (the bidder authorised at least
      // this amount since then).
      if (increased) own.prioritySequence = ev.sequence;
      this.ops.push({ op: "update", id: own.id, expectedVersion: own.version, maxMinor: own.maxMinor, prioritySequence: own.prioritySequence });
      own.version += 1;
      this.history.push({ instructionId: own.id, action: increased ? "INCREASED" : "DECREASED", previousMaxMinor: previous, newMaxMinor: cmd.max, statusAfter: "ACTIVE", lotSequence: ev.sequence });
      instruction = own;
    }

    if (deferred) return; // resolved atomically when the lot opens
    this.compete([], null, null, this.baseState());
    void instruction;
  }

  cancelMaximum(cmd: { bidderId: string }): void {
    const own = this.instructionOf(cmd.bidderId);
    if (!own) reject("INSTRUCTION_NOT_FOUND", "NO_ACTIVE_INSTRUCTION");
    if (FINAL_LOT_STATES.includes(this.s.status)) reject("LOT_CLOSED", `LOT_${this.s.status}`);
    const deferred = this.s.status === "PRE_BIDDING" && this.rules.advanceResolution === "AT_OPEN";
    if (this.rules.proxyCancellationPolicy === "DISALLOW") reject("INSTRUCTION_CHANGE_NOT_ALLOWED", "CANCELLATION_NOT_ALLOWED");
    if (!deferred && cmd.bidderId === this.s.leaderBidderId) reject("INSTRUCTION_CHANGE_NOT_ALLOWED", "LEADING");
    const ev = this.emit("ProxyInstructionCancelled", "PRIVATE", cmd.bidderId, { kind: own.kind }, { instructionId: own.id });
    this.endInstruction(own, "CANCELLED", ev.sequence, false);
  }

  /* ------------------------------------------------------------------ */
  /* Operator commands                                                   */
  /* ------------------------------------------------------------------ */

  transition(command: LotEngineCommand, opts: { sellBelowReserve?: boolean; overrideAuthorized?: boolean; reason?: string | null } = {}): { outcome: LotOutcome | null } {
    const to = assertLotTransition(command, this.s.status, this.s.auctionState);
    const reason = opts.reason ?? null;
    // Any transition other than the closing calls themselves ends the closing call.
    if (command !== "BEGIN_CLOSING" && command !== "GOING_TWICE") this.s.closingStage = 0;
    switch (command) {
      case "OPEN": {
        this.s.status = "OPEN";
        this.emit("LotOpened", "PUBLIC", null, {}, { reason });
        if (this.s.instructions.length > 0) {
          // Advance instructions compete now, exactly once (the status change makes OPEN unrepeatable).
          this.explanation.push(`resolving ${this.s.instructions.length} advance instruction(s) at open`);
          this.compete([], null, null, this.baseState());
        }
        return { outcome: null };
      }
      case "PAUSE":
        this.s.status = "PAUSED";
        this.emit("LotPaused", "PUBLIC", null, {}, { reason });
        return { outcome: null };
      case "RESUME":
        this.s.status = "OPEN";
        this.emit("LotResumed", "PUBLIC", null, {}, { reason });
        return { outcome: null };
      case "BEGIN_CLOSING":
        // "Going once". The closing call is authoritative state, never a client animation.
        this.s.status = "CLOSING";
        this.s.closingStage = 1;
        this.emit("LotClosingStarted", "PUBLIC", null, { stage: 1 }, { reason });
        return { outcome: null };
      case "GOING_TWICE":
        if (this.s.closingStage !== 1) reject("INVALID_STATE_TRANSITION", `LOT_CLOSING_STAGE_${this.s.closingStage}_GOING_TWICE`);
        this.s.closingStage = 2;
        this.emit("LotClosingAdvanced", "PUBLIC", null, { stage: 2 }, { reason });
        return { outcome: null };
      case "CLOSE":
        return this.close(Boolean(opts.sellBelowReserve), Boolean(opts.overrideAuthorized), reason);
      case "PASS":
        return this.finish("UNSOLD", "UNSOLD", "LotUnsold", { passed: true }, reason);
      case "WITHDRAW":
        return this.finish("WITHDRAWN", "WITHDRAWN", "LotWithdrawn", {}, reason);
      case "CANCEL":
        return this.finish("CANCELLED", "CANCELLED", "LotCancelled", {}, reason);
      case "REOPEN": {
        if (this.rules.reopenPolicy !== "UNSOLD_ONLY") reject("INVALID_STATE_TRANSITION", "REOPEN_NOT_ALLOWED");
        if (to !== "OPEN") reject("INVALID_STATE_TRANSITION", "REOPEN_NOT_ALLOWED");
        this.s.status = "OPEN";
        this.s.outcome = null;
        this.emit("LotReopened", "PUBLIC", null, {}, { reason });
        if (this.s.leaderBidderId) this.raised.add(this.s.leaderBidderId);
        return { outcome: null };
      }
    }
  }

  /** Auction-level transitions apply these to every lot (pre-bidding, cancellation, completion). */
  enablePreBidding(): void {
    if (this.s.status !== "QUEUED") return;
    this.s.status = "PRE_BIDDING";
    this.emit("LotPreBiddingOpened", "PUBLIC", null, {}, {});
  }

  /** Auction state changed (PAUSE/RESUME/START…): no lot event, but keeps the view consistent. */
  setAuctionState(state: AuctionRunState): void {
    this.s.auctionState = state;
  }

  closeUnopened(outcome: "UNSOLD" | "CANCELLED", reason: string | null): void {
    if (FINAL_LOT_STATES.includes(this.s.status)) return;
    if (outcome === "CANCELLED") this.finish("CANCELLED", "CANCELLED", "LotCancelled", { auctionCancelled: true }, reason);
    else this.finish("UNSOLD", "UNSOLD", "LotUnsold", { notOffered: true }, reason);
  }

  /**
   * VOID_BID correction (before closure): marks one accepted bid void and deterministically
   * recomputes the lot from the remaining valid bids; instructions exhausted at or after the void
   * bid's sequence compete again. `remaining` = all non-voided bids except the voided one.
   */
  voidBid(target: { id: string; lotSequence: bigint; bidderId: string | null }, remaining: { id: string; bidderId: string | null; amountMinor: bigint; lotSequence: bigint }[], reactivatable: InstructionState[], reason: string): void {
    if (FINAL_LOT_STATES.includes(this.s.status)) reject("INVALID_STATE_TRANSITION", "LOT_CLOSED_USE_VOID_AWARD");
    // Highest amount; among equal amounts the LATER bid leads (it is the earlier maximum's matching response).
    const best = [...remaining].sort((a, b) => (a.amountMinor !== b.amountMinor ? (a.amountMinor > b.amountMinor ? -1 : 1) : a.lotSequence > b.lotSequence ? -1 : 1))[0] ?? null;
    const previousLeader = this.s.leaderBidderId;
    this.s.currentPriceMinor = best?.amountMinor ?? null;
    this.s.leaderBidderId = best?.bidderId ?? null;
    this.s.leadingBidId = best?.id ?? null;
    this.s.leadingBidSequence = best?.lotSequence ?? null;
    this.s.bidCount = Math.max(0, this.s.bidCount - 1);
    const ev = this.emit("AdministrativeCorrectionRecorded", "PUBLIC", target.bidderId, { correctionType: "VOID_BID", voidedSequence: Number(target.lotSequence) }, { reason, voidedBidId: target.id, previousLeader });
    // A voided bid may have exhausted instructions that can compete again.
    for (const inst of reactivatable) {
      if (this.instructionOf(inst.bidderId)) continue; // bidder already has another active instruction
      this.s.instructions.push({ ...inst });
      this.ops.push({ op: "update", id: inst.id, expectedVersion: inst.version, status: "ACTIVE", endedSequence: null });
      inst.version += 1;
      this.history.push({ instructionId: inst.id, action: "REACTIVATED", previousMaxMinor: inst.maxMinor, newMaxMinor: inst.maxMinor, statusAfter: "ACTIVE", lotSequence: ev.sequence });
      this.raised.add(inst.bidderId);
    }
    if (this.s.leaderBidderId) this.raised.add(this.s.leaderBidderId);
    if (this.s.instructions.length > 0 && this.acceptingOrPausedLive()) this.compete([], null, null, this.baseState());
    this.updateReserve();
    if (previousLeader !== this.s.leaderBidderId) this.emit("LeadingBidderChanged", "PUBLIC", null, {}, { leaderBidderId: this.s.leaderBidderId, previousLeaderBidderId: previousLeader });
  }

  /** VOID_AWARD correction (after closure): the lot becomes UNSOLD; it is never reopened automatically. */
  voidAward(reason: string): void {
    if (this.s.status !== "SOLD") reject("INVALID_STATE_TRANSITION", `LOT_${this.s.status}_VOID_AWARD`);
    this.s.status = "UNSOLD";
    this.s.outcome = "UNSOLD";
    this.emit("AdministrativeCorrectionRecorded", "PUBLIC", null, { correctionType: "VOID_AWARD" }, { reason });
  }

  /* ------------------------------------------------------------------ */
  /* Internals                                                           */
  /* ------------------------------------------------------------------ */

  private acceptingOrPausedLive(): boolean {
    return this.s.status === "OPEN" || this.s.status === "CLOSING" || this.s.status === "PAUSED" || (this.s.status === "PRE_BIDDING" && this.rules.advanceResolution === "IMMEDIATE");
  }

  private phaseFor(kind: "DIRECT" | "MAXIMUM" | "FIXED"): BidPhase {
    const phase = biddingPhase(this.s.auctionState, this.s.status);
    if (phase === "ADVANCE") {
      if (!this.rules.absenteeBidsEnabled) reject("BID_TYPE_NOT_ALLOWED", "ABSENTEE_BIDS_DISABLED");
      assertBeforeCutoff(this.ctx.now, this.rules.preBidCutoffAt);
      if (kind === "MAXIMUM" && !this.rules.proxyBidsEnabled) reject("BID_TYPE_NOT_ALLOWED", "MAX_BIDS_DISABLED");
    } else {
      if (kind === "DIRECT" && !this.rules.directBidsEnabled) reject("BID_TYPE_NOT_ALLOWED", "DIRECT_BIDS_DISABLED");
      if (kind === "MAXIMUM" && !this.rules.proxyBidsEnabled) reject("BID_TYPE_NOT_ALLOWED", "MAX_BIDS_DISABLED");
      if (kind === "FIXED") reject("BID_TYPE_NOT_ALLOWED", "FIXED_ONLY_IN_ADVANCE");
    }
    return phase;
  }

  private assertSubmitterEligible(bidderId: string): void {
    const e = this.ctx.eligibility(bidderId);
    if (!e.eligible) reject(e.code ?? "BIDDER_NOT_APPROVED", e.issue ?? "NOT_ELIGIBLE", "bidder");
  }

  private instructionOf(bidderId: string): InstructionState | undefined {
    return this.s.instructions.find((i) => i.bidderId === bidderId);
  }

  private endInstruction(inst: InstructionState, status: "EXHAUSTED" | "CANCELLED" | "WON" | "LOST" | "CLOSED", sequence: bigint, quiet = true): void {
    this.s.instructions = this.s.instructions.filter((i) => i.id !== inst.id);
    this.ops.push({ op: "update", id: inst.id, expectedVersion: inst.version, status, endedSequence: sequence });
    inst.version += 1;
    this.history.push({ instructionId: inst.id, action: status, previousMaxMinor: inst.maxMinor, newMaxMinor: inst.maxMinor, statusAfter: status, lotSequence: sequence });
    this.changed = true;
    void quiet;
  }

  /**
   * Resolves competition among the current leader (standing bid or its instruction), every ACTIVE
   * instruction of an eligible bidder and the extra contenders of this command.
   */
  private baseState(): { price: bigint | null; leader: string | null; leadingSequence: bigint | null } {
    return { price: this.s.currentPriceMinor, leader: this.s.leaderBidderId, leadingSequence: this.s.leadingBidSequence };
  }

  private compete(extra: Contender[], lastRecorded: { bidderId: string; amount: bigint } | null, causeSequence: bigint | null, base: { price: bigint | null; leader: string | null; leadingSequence: bigint | null }): void {
    const contenders = new Map<string, Contender>();
    for (const c of extra) contenders.set(c.bidderId, c);

    for (const inst of [...this.s.instructions]) {
      if (contenders.has(inst.bidderId)) continue;
      if (!this.ctx.eligibility(inst.bidderId).eligible) {
        // Suspended / revoked / declined bidders' instructions stop executing (never erased).
        const ev = this.emit("ProxyInstructionSuspended", "PRIVATE", inst.bidderId, {}, { instructionId: inst.id, reason: "BIDDER_NOT_ELIGIBLE" });
        this.endInstruction(inst, "CLOSED", ev.sequence);
        continue;
      }
      const isLeader = inst.bidderId === base.leader;
      contenders.set(inst.bidderId, {
        bidderId: inst.bidderId,
        ceiling: isLeader && base.price !== null ? maxOf(inst.maxMinor, base.price) : inst.maxMinor,
        priority: inst.prioritySequence,
        floor: inst.kind === "FIXED" ? inst.maxMinor : null,
        instructionId: inst.id,
        instructionKind: inst.kind,
      });
    }
    const leader = base.leader;
    if (leader && !contenders.has(leader) && base.price !== null) {
      // A leader without an instruction (or whose instruction stopped) competes with its standing bid.
      contenders.set(leader, { bidderId: leader, ceiling: base.price, priority: base.leadingSequence ?? 0n, floor: null, instructionId: null, instructionKind: null });
    }
    if (contenders.size === 0) return;

    // Non-leading instructions that cannot reach the next minimum never compete (defensive: they
    // are normally already exhausted).
    if (base.price !== null) {
      const minimum = this.rules.schedule.nextAbove(base.price);
      for (const c of [...contenders.values()]) {
        if (c.bidderId === leader || extra.some((e) => e.bidderId === c.bidderId)) continue;
        if (c.ceiling < minimum) {
          contenders.delete(c.bidderId);
          const inst = this.instructionOf(c.bidderId);
          if (inst) this.endInstruction(inst, "EXHAUSTED", causeSequence ?? this.s.sequence);
        }
      }
    }

    const result = resolve({
      currentPriceMinor: base.price,
      leaderBidderId: leader,
      lastRecorded,
      opening: this.opening,
      schedule: this.rules.schedule,
      contenders: [...contenders.values()],
    });
    this.explanation.push(...result.explanation, `winner=${result.winner.bidderId} price=${result.price}`);

    for (const b of result.bids) {
      const inst = b.instructionId ? this.s.instructions.find((i) => i.id === b.instructionId) : undefined;
      this.recordBid({ bidderId: b.bidderId, amount: b.amount, type: b.type, source: inst?.source === "ABSENTEE" ? "ABSENTEE" : "PROXY", instructionId: b.instructionId });
    }
    // The final price/leader is the resolution result (recordBid already moved them there).
    if (this.s.currentPriceMinor !== result.price || this.s.leaderBidderId !== result.winner.bidderId) {
      throw new Error("RESOLUTION_INVARIANT: recorded bids do not match the resolved state");
    }
    const lastSeq = this.s.sequence;
    for (const loser of result.exhausted) {
      const inst = this.instructionOf(loser.bidderId);
      if (inst) this.endInstruction(inst, "EXHAUSTED", lastSeq);
    }
    this.updateReserve();
    if (this.before.leaderBidderId !== this.s.leaderBidderId) {
      this.emit("LeadingBidderChanged", "PUBLIC", null, {}, { leaderBidderId: this.s.leaderBidderId, previousLeaderBidderId: this.before.leaderBidderId });
    }
  }

  private recordBid(b: { bidderId: string; amount: bigint; type: "DIRECT" | "AUTOMATIC"; source: BidSource; instructionId: string | null }): NewBid {
    if (this.s.status === "CLOSING") {
      // A bid accepted before authoritative closure interrupts the closing call: the lot returns
      // to open bidding and the auctioneer must call it again (package 04, BIDDING_RULES.md).
      this.s.status = "OPEN";
      const stage = this.s.closingStage;
      this.s.closingStage = 0;
      this.emit("LotClosingInterrupted", "PUBLIC", null, { interruptedStage: stage }, {});
    }
    const id = this.ctx.newId();
    this.s.currentPriceMinor = b.amount;
    this.s.leaderBidderId = b.bidderId;
    this.s.leadingBidId = id;
    this.s.bidCount += 1;
    const ev = this.emit(b.type === "AUTOMATIC" ? "AutomaticBidAccepted" : "BidAccepted", "PUBLIC", b.bidderId, { amount: money(b.amount, this.s.currency), bidType: b.type, source: b.source }, { bidId: id, bidderId: b.bidderId, instructionId: b.instructionId });
    this.s.leadingBidSequence = ev.sequence;
    const bid: NewBid = { id, bidderId: b.bidderId, amountMinor: b.amount, bidType: b.type, source: b.source, lotSequence: ev.sequence, instructionId: b.instructionId };
    this.bids.push(bid);
    // The public payload carries the lot view AFTER this bid.
    ev.publicPayload = { ...ev.publicPayload, lot: this.publicView() };
    return bid;
  }

  private updateReserve(): void {
    const met = isReserveMet(this.s.reserveMinor, this.s.currentPriceMinor);
    if (met === this.s.reserveMet) return;
    this.s.reserveMet = met;
    if (this.s.reserveMinor === null || this.s.reserveMinor <= 0n) return;
    const visible = this.rules.reserveVisibility === "SHOW_MET";
    this.emit("ReserveConditionChanged", visible ? "PUBLIC" : "PRIVATE", null, visible ? { reserveMet: met } : {}, { reserveMet: met });
  }

  private close(sellBelowReserve: boolean, overrideAuthorized: boolean, reason: string | null): { outcome: LotOutcome } {
    const hasLeader = this.s.leaderBidderId !== null && this.s.leadingBidId !== null;
    const decision = decideClose(hasLeader, this.s.reserveMet, sellBelowReserve, overrideAuthorized);
    if (decision.outcome === "SOLD") {
      this.s.status = "SOLD";
      this.s.outcome = "SOLD";
      const ev = this.emit("LotSold", "PUBLIC", null, {}, { winnerBidderId: this.s.leaderBidderId, belowReserveOverride: decision.belowReserveOverride, reason });
      for (const inst of [...this.s.instructions]) this.endInstruction(inst, inst.bidderId === this.s.leaderBidderId ? "WON" : "LOST", ev.sequence);
      this.award = { id: this.ctx.newId(), winnerBidderId: this.s.leaderBidderId!, winningBidId: this.s.leadingBidId!, hammerMinor: this.s.currentPriceMinor!, closureEventId: ev.id, belowReserveOverride: decision.belowReserveOverride };
      const awardEv = this.emit("AwardCreated", "PRIVATE", this.s.leaderBidderId, {}, { awardId: this.award.id, winnerBidderId: this.award.winnerBidderId, hammerMinor: this.award.hammerMinor.toString(), belowReserveOverride: decision.belowReserveOverride });
      void awardEv;
      return { outcome: "SOLD" };
    }
    return this.finish("UNSOLD", decision.outcome, "LotUnsold", {}, reason);
  }

  private finish(status: LotState, outcome: LotOutcome, eventType: string, publicExtra: Record<string, unknown>, reason: string | null): { outcome: LotOutcome } {
    this.s.status = status;
    this.s.outcome = outcome;
    const ev = this.emit(eventType, "PUBLIC", null, publicExtra, { reason, outcome });
    for (const inst of [...this.s.instructions]) this.endInstruction(inst, "CLOSED", ev.sequence);
    return { outcome };
  }

  /** Appends an event with the next sequence numbers. Public payloads get the lot view after the change. */
  private emit(type: string, visibility: "PUBLIC" | "PRIVATE", subjectBidderId: string | null, publicExtra: Record<string, unknown>, privatePayload: Record<string, unknown>): NewEvent {
    this.changed = true;
    this.s.sequence += 1n;
    let publicSequence: bigint | null = null;
    if (visibility === "PUBLIC") {
      this.s.publicSequence += 1n;
      publicSequence = this.s.publicSequence;
    }
    const ev: NewEvent = {
      id: this.ctx.newId(),
      type,
      sequence: this.s.sequence,
      publicSequence,
      visibility,
      subjectBidderId,
      publicPayload: visibility === "PUBLIC" ? { ...publicExtra, lot: this.publicView() } : null,
      privatePayload: { ...privatePayload },
    };
    this.events.push(ev);
    return ev;
  }
}

export function cloneSnapshot(s: LotSnapshot): LotSnapshot {
  return { ...s, instructions: s.instructions.map((i) => ({ ...i })) };
}
