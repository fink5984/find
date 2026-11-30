/**
 * Application service of the auction engine: bidder commands (direct bid, maximum bid, cancel),
 * operator state transitions and administrative corrections. Transport-independent: the HTTP
 * controllers and the simulator call it with already-resolved internal references.
 *
 * Every method runs inside CommandProcessor.run (idempotency + one transaction + retries) and
 * follows the documented lock order (infrastructure/engine.repository.ts).
 */
import { HttpStatus, Injectable } from "@nestjs/common";
import type { AuctionEngineCommand, BidCommandResultDto, BidSource, CorrectionType, EngineCommandResultDto, LotEngineCommand, ManageLotEngineDto } from "@find/contracts";
import type { Prisma } from "@find/db";
import { ApiException, notFound } from "../../../common/errors.js";
import { PrismaService } from "../../../database/prisma.service.js";
import { eligibilityFrom } from "../domain/eligibility.js";
import { type Eligibility, type EngineResult, type InstructionState, LotEngine, type LotSnapshot } from "../domain/lot-engine.js";
import { parsePositiveMinor, assertCurrency } from "../domain/money.js";
import { reject, Rejection } from "../domain/rejection.js";
import type { BiddingRules } from "../domain/rules.js";
import { assertAuctionTransition, FINAL_LOT_STATES, LIVE_LOT_STATES } from "../domain/state-machine.js";
import { commitment, ensureLotStates, type ExecutionRow, lockAuction, lockExecution, lockExposures, lockLot, loadEligibility, persistLotResult, type Tx } from "../infrastructure/engine.repository.js";
import { uuidv7 } from "../infrastructure/ids.js";
import { type CommandContext, CommandProcessor, type CommandResult } from "./command-processor.js";
import { EngineQueries } from "./queries.service.js";
import { RulesService } from "./rules.service.js";

export interface LotRef {
  houseId: string;
  auctionId: string;
  lotId: string;
}

export interface AuctionRef {
  houseId: string;
  auctionId: string;
}

/**
 * Optional steps run INSIDE the engine command's transaction (package 04 live studio):
 * `before` runs first, before the engine's own locks, so a live session row lock taken there
 * keeps one global order (session, auction, execution, lot, bidders); `after` runs once the
 * plan is persisted (session pointer and queue updates commit atomically with the engine change).
 * A Rejection thrown by either is recorded durably like any engine rejection.
 */
export interface EngineHooks {
  before?: (tx: Tx) => Promise<void>;
  after?: (tx: Tx, info: { commandId: string; lotStatus: string | null }) => Promise<void>;
}

const NOT_ELIGIBLE: Eligibility = { eligible: false, code: "BIDDER_NOT_APPROVED", issue: "UNKNOWN_BIDDER", aggregateLimit: null, perLotLimit: null };

@Injectable()
export class AuctionEngineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly processor: CommandProcessor,
    private readonly rules: RulesService,
    private readonly queries: EngineQueries,
  ) {}

  /* ================================================================== */
  /* Shared building blocks                                              */
  /* ================================================================== */

  /** Locks exec (2) + lot (3) and loads rules; validates the auction may take engine commands. */
  private async openLot(tx: Tx, ref: LotRef, mode: "SHARE" | "UPDATE", requirePublished: boolean): Promise<{ exec: ExecutionRow; rules: BiddingRules; snap: LotSnapshot }> {
    const exec = await lockExecution(tx, ref.auctionId, mode);
    if (!exec) reject("ENGINE_NOT_INITIALIZED", "ENGINE_NOT_INITIALIZED");
    if (exec.isExternalHistorical) reject("HISTORICAL_AUCTION_NOT_BIDDABLE");
    if (requirePublished && !exec.isSandbox && exec.publicationStatus !== "PUBLISHED") reject("AUCTION_NOT_OPEN", "NOT_PUBLISHED");
    const rules = await this.rules.load(tx, exec.ruleVersionId);
    const snap = await lockLot(tx, ref.lotId, ref.auctionId, exec.runState);
    if (!snap) throw notFound("Lot");
    return { exec, rules, snap };
  }

  /** Locks (4)(5) and evaluates the eligibility of every bidder the command may act for. */
  private async eligibility(tx: Tx, auctionId: string, rules: BiddingRules, ids: (string | null)[]): Promise<(id: string) => Eligibility> {
    const rows = await loadEligibility(tx, auctionId, ids.filter((x): x is string => !!x));
    const cache = new Map<string, Eligibility>();
    for (const [id, row] of rows) cache.set(id, eligibilityFrom({ approvalRequired: rules.approvalRequired, userActive: row.userActive, emailVerified: row.emailVerified, registration: row.registration }));
    return (id) => cache.get(id) ?? NOT_ELIGIBLE;
  }

  /**
   * After an operator action or correction raised commitments, lock (6) the affected bidders'
   * exposure rows and verify their limits against the new state (written in this transaction).
   */
  private async postCheckLimits(tx: Tx, ref: LotRef, rules: BiddingRules, result: EngineResult, elig: (id: string) => Eligibility, skip: string | null): Promise<void> {
    const ids = [...result.commitmentRaised].filter((id) => id !== skip);
    if (!ids.length) return;
    await lockExposures(tx, ref.auctionId, ref.houseId, ids);
    for (const id of ids.sort()) {
      const e = elig(id);
      const total = await commitment(tx, ref.auctionId, id, null);
      const aggregate = rules.aggregateLimitPolicy === "MAX_COMMITMENT" ? e.aggregateLimit : null;
      if (aggregate !== null && total > aggregate) reject("BIDDING_LIMIT_EXCEEDED", "AGGREGATE_LIMIT_OF_AFFECTED_BIDDER");
    }
  }

  private async persist(tx: Tx, cmd: CommandContext, exec: ExecutionRow, result: EngineResult, actorUserId: string | null): Promise<void> {
    const ids = await persistLotResult(tx, { commandId: cmd.id, actorUserId, correlationId: cmd.spec.correlationId, receivedAt: cmd.receivedAt, acceptedAt: exec.now, ruleVersionId: exec.ruleVersionId }, result);
    if (ids.length) cmd.wroteEvents = true;
  }

  private async bidderResult(tx: Tx, cmd: CommandContext, ref: LotRef, bidderId: string, outcome: "ACCEPTED" | "REJECTED", code: Rejection["code"] | null, state?: { snap: LotSnapshot; rules: BiddingRules; now: Date }): Promise<BidCommandResultDto> {
    let lot;
    let status;
    if (state) {
      lot = this.queries.publicLot(state.snap, state.rules, state.now, state.now);
      status = { lotId: ref.lotId, lotNumber: state.snap.lotNumber, status: state.snap.status, leaderBidderId: state.snap.leaderBidderId, currency: state.snap.currency };
    } else {
      lot = await this.queries.lotSnapshot(tx, ref.auctionId, ref.lotId);
      const row = await tx.$queryRaw<{ lot_number: string; status: LotSnapshot["status"]; leader: string | null; currency: string }[]>`
        SELECT l.lot_number, l.status::text AS status, s.leader_bidder_id AS leader, a.currency
          FROM lot l JOIN auction a ON a.id = l.auction_id LEFT JOIN lot_bidding_state s ON s.lot_id = l.id WHERE l.id = ${ref.lotId}::uuid`;
      status = { lotId: ref.lotId, lotNumber: row[0]!.lot_number, status: row[0]!.status, leaderBidderId: row[0]!.leader, currency: row[0]!.currency };
    }
    const you = await this.queries.myLotStatus(tx, status, bidderId);
    return { commandId: cmd.id, idempotencyKey: cmd.spec.idempotencyKey, commandType: cmd.spec.commandType, outcome, code, replayed: false, lot, you, committedAt: new Date().toISOString() };
  }

  private withReplay(r: CommandResult<BidCommandResultDto>): CommandResult<BidCommandResultDto> {
    return r.replayed ? { ...r, response: { ...r.response, replayed: true } } : r;
  }

  /* ================================================================== */
  /* Bidder commands                                                     */
  /* ================================================================== */

  /**
   * Shared path of PLACE_BID / SET_MAX_BID: locks exec (SHARE) → lot → registrations/users →
   * the submitter's exposure row, computes its commitment on other lots, runs the engine.
   */
  private async bidderCommand(
    ref: LotRef,
    actorUserId: string,
    commandType: "PLACE_BID" | "SET_MAX_BID" | "CANCEL_MAX_BID",
    key: string,
    payload: Record<string, unknown>,
    correlationId: string | null,
    expectedStateVersion: number | undefined,
    act: (engine: LotEngine, other: bigint) => void,
    opts: { bidderId?: string; hooks?: EngineHooks } = {},
  ): Promise<CommandResult<BidCommandResultDto>> {
    const bidderId = opts.bidderId ?? actorUserId;
    const result = await this.processor.run<BidCommandResultDto>(
      { houseId: ref.houseId, auctionId: ref.auctionId, lotId: ref.lotId, actorUserId, commandType, idempotencyKey: key, payload, correlationId },
      async (tx, cmd) => {
        await opts.hooks?.before?.(tx);
        const { exec, rules, snap } = await this.openLot(tx, ref, "SHARE", true);
        if (typeof payload.currency === "string") assertCurrency(payload.currency, rules.currency);
        if (expectedStateVersion !== undefined && BigInt(expectedStateVersion) !== snap.stateVersion) reject("STALE_STATE", "STALE_STATE");
        const elig = await this.eligibility(tx, ref.auctionId, rules, [bidderId, snap.leaderBidderId, ...snap.instructions.map((i) => i.bidderId)]);
        let other = 0n;
        if (commandType !== "CANCEL_MAX_BID") {
          await lockExposures(tx, ref.auctionId, ref.houseId, [bidderId]);
          other = await commitment(tx, ref.auctionId, bidderId, ref.lotId);
        }
        const engine = new LotEngine(snap, rules, { now: exec.now, newId: uuidv7, eligibility: elig });
        act(engine, other);
        const out = engine.result();
        await this.persist(tx, cmd, exec, out, actorUserId);
        await opts.hooks?.after?.(tx, { commandId: cmd.id, lotStatus: out.state.status });
        return this.bidderResult(tx, cmd, ref, bidderId, "ACCEPTED", null, { snap: out.state, rules, now: exec.now });
      },
      (tx, rejection, cmd) => this.bidderResult(tx, cmd, ref, bidderId, "REJECTED", rejection.code),
    );
    return this.withReplay(result);
  }

  /** Validates amount/currency shape BEFORE any transaction (never trusts client arithmetic). */
  private shape<T>(fn: () => T): T {
    try {
      return fn();
    } catch (error) {
      if (error instanceof Rejection) throw new ApiException(422 as HttpStatus, error.code, error.code, [{ field: error.field, issue: error.issue }]);
      throw error;
    }
  }

  placeBid(ref: LotRef, actorUserId: string, input: { amountMinor: string; currency: string; idempotencyKey: string; expectedStateVersion?: number }, correlationId: string | null, source: BidSource = "ONLINE"): Promise<CommandResult<BidCommandResultDto>> {
    const amount = this.shape(() => parsePositiveMinor(input.amountMinor, "amountMinor"));
    return this.bidderCommand(ref, actorUserId, "PLACE_BID", input.idempotencyKey, { amountMinor: amount.toString(), currency: input.currency, source }, correlationId, input.expectedStateVersion, (engine, other) =>
      engine.placeDirectBid({ bidderId: actorUserId, amount, source, otherLotsCommitment: other }),
    );
  }

  /**
   * Package 04: a direct bid entered by authorised staff for a registered, approved bidder (FLOOR
   * paddle or TELEPHONE). Same engine path, locks and limits as an online bid. The command's actor
   * is the staff member (audit and idempotency scope); the bid's bidder is the represented user.
   * There is no anonymous or synthetic bidder.
   */
  placeBidFor(ref: LotRef, staffUserId: string, bidderId: string, source: "FLOOR" | "TELEPHONE", input: { amountMinor: string; currency: string; idempotencyKey: string; expectedStateVersion?: number }, correlationId: string | null, hooks?: EngineHooks): Promise<CommandResult<BidCommandResultDto>> {
    const amount = this.shape(() => parsePositiveMinor(input.amountMinor, "amountMinor"));
    return this.bidderCommand(
      ref,
      staffUserId,
      "PLACE_BID",
      input.idempotencyKey,
      { amountMinor: amount.toString(), currency: input.currency, source, bidderId },
      correlationId,
      input.expectedStateVersion,
      (engine, other) => engine.placeDirectBid({ bidderId, amount, source, otherLotsCommitment: other }),
      { bidderId, hooks },
    );
  }

  setMaxBid(ref: LotRef, actorUserId: string, input: { maxAmountMinor: string; currency: string; idempotencyKey: string; kind?: "MAXIMUM" | "FIXED"; expectedStateVersion?: number }, correlationId: string | null): Promise<CommandResult<BidCommandResultDto>> {
    const max = this.shape(() => parsePositiveMinor(input.maxAmountMinor, "maxAmountMinor"));
    const kind = input.kind ?? "MAXIMUM";
    return this.bidderCommand(ref, actorUserId, "SET_MAX_BID", input.idempotencyKey, { maxAmountMinor: max.toString(), currency: input.currency, kind }, correlationId, input.expectedStateVersion, (engine, other) =>
      engine.setMaximum({ bidderId: actorUserId, max, kind, source: "ONLINE", otherLotsCommitment: other }),
    );
  }

  cancelMaxBid(ref: LotRef, actorUserId: string, input: { idempotencyKey: string }, correlationId: string | null): Promise<CommandResult<BidCommandResultDto>> {
    return this.bidderCommand(ref, actorUserId, "CANCEL_MAX_BID", input.idempotencyKey, {}, correlationId, undefined, (engine) => engine.cancelMaximum({ bidderId: actorUserId }));
  }

  /** Recovery after a lost response: the committed outcome of an earlier command, by key. */
  async lookupCommand(auctionId: string, actorUserId: string, idempotencyKey: string): Promise<BidCommandResultDto | null> {
    const row = await this.prisma.client.auctionCommand.findUnique({ where: { actorUserId_auctionId_idempotencyKey: { actorUserId, auctionId, idempotencyKey } }, select: { status: true, response: true } });
    if (!row || row.status === "PENDING" || !row.response) return null;
    return { ...(row.response as unknown as BidCommandResultDto), replayed: true };
  }

  /* ================================================================== */
  /* Operator: auction transitions                                       */
  /* ================================================================== */

  async auctionCommand(ref: AuctionRef, actorUserId: string, command: AuctionEngineCommand, key: string, reason: string | null, correlationId: string | null, hooks?: EngineHooks): Promise<CommandResult<EngineCommandResultDto>> {
    return this.processor.run<EngineCommandResultDto>(
      { houseId: ref.houseId, auctionId: ref.auctionId, lotId: null, actorUserId, commandType: `AUCTION_${command}`, idempotencyKey: key, payload: { reason }, correlationId },
      async (tx, cmd) => {
        await hooks?.before?.(tx);
        await lockAuction(tx, ref.auctionId, "UPDATE"); // before lazy initialisation (no double init)
        if (command === "ENABLE_PRE_BIDDING" || command === "START" || command === "CANCEL") await this.rules.ensureInitialized(tx, ref.auctionId);
        const exec = await lockExecution(tx, ref.auctionId, "UPDATE");
        if (!exec) reject("ENGINE_NOT_INITIALIZED", "ENGINE_NOT_INITIALIZED");
        if (exec.isExternalHistorical) reject("HISTORICAL_AUCTION_NOT_BIDDABLE");
        if ((command === "ENABLE_PRE_BIDDING" || command === "START") && !exec.isSandbox && exec.publicationStatus !== "PUBLISHED") reject("AUCTION_NOT_OPEN", "NOT_PUBLISHED");
        const to = assertAuctionTransition(command, exec.runState);
        const rules = await this.rules.load(tx, exec.ruleVersionId);
        const from = exec.runState;

        // Lot-level effects (all lots locked in ascending lot_id order while exec is FOR UPDATE).
        if (command === "ENABLE_PRE_BIDDING" || command === "COMPLETE" || command === "CANCEL" || command === "START") {
          await ensureLotStates(tx, ref.auctionId);
          const lots = await tx.$queryRaw<{ id: string; status: string }[]>`SELECT id, status::text AS status FROM lot WHERE auction_id = ${ref.auctionId}::uuid ORDER BY id`;
          if (command === "COMPLETE" && lots.some((l) => LIVE_LOT_STATES.includes(l.status as never))) reject("INVALID_STATE_TRANSITION", "LOTS_STILL_OPEN");
          for (const l of lots) {
            if (FINAL_LOT_STATES.includes(l.status as never)) continue;
            if (command === "START") continue;
            if (command === "ENABLE_PRE_BIDDING" && l.status !== "QUEUED") continue;
            const snap = (await lockLot(tx, l.id, ref.auctionId, to))!;
            const elig = await this.eligibility(tx, ref.auctionId, rules, snap.instructions.map((i) => i.bidderId));
            const engine = new LotEngine(snap, rules, { now: exec.now, newId: uuidv7, eligibility: elig });
            if (command === "ENABLE_PRE_BIDDING") engine.enablePreBidding();
            else engine.closeUnopened(command === "CANCEL" ? "CANCELLED" : "UNSOLD", reason);
            await this.persist(tx, cmd, exec, engine.result(), actorUserId);
          }
        }
        await tx.$executeRaw`UPDATE auction SET run_state = ${to}::auction_run_state, updated_at = now() WHERE id = ${ref.auctionId}::uuid`;
        const type = { ENABLE_PRE_BIDDING: "AuctionPreBiddingOpened", START: "AuctionStarted", PAUSE: "AuctionPaused", RESUME: "AuctionResumed", COMPLETE: "AuctionCompleted", CANCEL: "AuctionCancelled" }[command];
        await this.rules.appendAuctionEvent(tx, exec, { type, visibility: "PUBLIC", publicPayload: { status: to }, privatePayload: { from, reason } }, { actorUserId, correlationId, commandId: cmd.id });
        cmd.wroteEvents = true;
        await hooks?.after?.(tx, { commandId: cmd.id, lotStatus: null });
        return { commandId: cmd.id, commandType: cmd.spec.commandType, outcome: "ACCEPTED", code: null, replayed: false, runState: to, lot: null };
      },
      async (tx, rejection, cmd) => {
        const a = await tx.auction.findUniqueOrThrow({ where: { id: ref.auctionId }, select: { runState: true } });
        return { commandId: cmd.id, commandType: cmd.spec.commandType, outcome: "REJECTED", code: rejection.code, replayed: false, runState: a.runState, lot: null };
      },
    );
  }

  /* ================================================================== */
  /* Operator: lot transitions                                           */
  /* ================================================================== */

  async lotCommand(
    ref: LotRef,
    actorUserId: string,
    command: LotEngineCommand,
    opts: { key: string; reason: string | null; expectedStateVersion?: number; sellBelowReserve?: boolean; overrideAuthorized?: boolean; confidential?: boolean; requireClosingStage?: number; hooks?: EngineHooks },
    correlationId: string | null,
  ): Promise<CommandResult<EngineCommandResultDto>> {
    return this.processor.run<EngineCommandResultDto>(
      { houseId: ref.houseId, auctionId: ref.auctionId, lotId: ref.lotId, actorUserId, commandType: `LOT_${command}`, idempotencyKey: opts.key, payload: { reason: opts.reason, sellBelowReserve: Boolean(opts.sellBelowReserve) }, correlationId },
      async (tx, cmd) => {
        // A LIVE sale permits at most one open lot: OPEN/REOPEN serialise on the auction row
        // (FOR UPDATE). The format never changes during execution, so it is read without a lock —
        // taking SHARE first and upgrading would deadlock two concurrent opens.
        await opts.hooks?.before?.(tx);
        const fmt = await tx.$queryRaw<{ format: string }[]>`SELECT format::text AS format FROM auction WHERE id = ${ref.auctionId}::uuid`;
        const serialize = fmt[0]?.format === "LIVE" && (command === "OPEN" || command === "REOPEN");
        const { exec, rules, snap } = await this.openLot(tx, ref, serialize ? "UPDATE" : "SHARE", false);
        if (opts.expectedStateVersion !== undefined && BigInt(opts.expectedStateVersion) !== snap.stateVersion) reject("STALE_STATE", "STALE_STATE");
        // Live hammer safeguard: a sale is confirmed only from the closing call the operator saw.
        if (opts.requireClosingStage !== undefined && (snap.status !== "CLOSING" || snap.closingStage < opts.requireClosingStage)) reject("INVALID_STATE_TRANSITION", "CLOSING_CALL_REQUIRED");
        if (serialize) {
          const open = await tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM lot WHERE auction_id = ${ref.auctionId}::uuid AND id <> ${ref.lotId}::uuid AND status IN ('OPEN', 'PAUSED', 'CLOSING')`;
          if ((open[0]?.n ?? 0n) > 0n) reject("INVALID_STATE_TRANSITION", "LIVE_SALE_HAS_OPEN_LOT");
        }
        if (opts.sellBelowReserve && command === "CLOSE" && rules.auctioneerOverridePolicy !== "RESERVE_OVERRIDE_WITH_AUTHORIZATION") reject("INVALID_STATE_TRANSITION", "RESERVE_OVERRIDE_NOT_PERMITTED_BY_RULES");
        const elig = await this.eligibility(tx, ref.auctionId, rules, [snap.leaderBidderId, ...snap.instructions.map((i) => i.bidderId)]);
        const engine = new LotEngine(snap, rules, { now: exec.now, newId: uuidv7, eligibility: elig });
        engine.transition(command, { sellBelowReserve: opts.sellBelowReserve, overrideAuthorized: opts.overrideAuthorized, reason: opts.reason });
        const out = engine.result();
        await this.persist(tx, cmd, exec, out, actorUserId);
        if (out.award?.belowReserveOverride) {
          await tx.administrativeCorrection.create({
            data: { id: uuidv7(), houseId: ref.houseId, auctionId: ref.auctionId, lotId: ref.lotId, actorUserId, commandId: cmd.id, correctionType: "RESERVE_OVERRIDE", targetType: "lot", targetId: ref.lotId, reason: opts.reason ?? "", previousState: { reserveMet: false, status: snap.status }, correctedState: { status: "SOLD", hammerMinor: out.award.hammerMinor.toString() }, financialImpact: "NONE", eventId: out.award.closureEventId },
          });
        }
        await this.postCheckLimits(tx, ref, rules, out, elig, null);
        await opts.hooks?.after?.(tx, { commandId: cmd.id, lotStatus: out.state.status });
        return { commandId: cmd.id, commandType: cmd.spec.commandType, outcome: "ACCEPTED", code: null, replayed: false, runState: exec.runState, lot: await this.manageLot(tx, ref, Boolean(opts.confidential)) };
      },
      async (tx, rejection, cmd) => ({ commandId: cmd.id, commandType: cmd.spec.commandType, outcome: "REJECTED", code: rejection.code, replayed: false, runState: (await tx.auction.findUniqueOrThrow({ where: { id: ref.auctionId }, select: { runState: true } })).runState, lot: await this.manageLot(tx, ref, Boolean(opts.confidential)) }),
    );
  }

  /* ================================================================== */
  /* Corrections                                                         */
  /* ================================================================== */

  async correction(ref: LotRef, actorUserId: string, input: { type: CorrectionType; bidSequence?: number; reason: string; key: string; confidential?: boolean }, correlationId: string | null): Promise<CommandResult<EngineCommandResultDto>> {
    const reason = input.reason.trim();
    if (reason.length < 5) throw new ApiException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Request validation failed", [{ field: "reason", issue: "REASON_REQUIRED" }]);
    return this.processor.run<EngineCommandResultDto>(
      { houseId: ref.houseId, auctionId: ref.auctionId, lotId: ref.lotId, actorUserId, commandType: `CORRECTION_${input.type}`, idempotencyKey: input.key, payload: { bidSequence: input.bidSequence ?? null, reason }, correlationId },
      async (tx, cmd) => {
        const { exec, rules, snap } = await this.openLot(tx, ref, "SHARE", false);
        const elig = await this.eligibility(tx, ref.auctionId, rules, [snap.leaderBidderId, ...snap.instructions.map((i) => i.bidderId)]);
        const engine = new LotEngine(snap, rules, { now: exec.now, newId: uuidv7, eligibility: elig });
        const correctionId = uuidv7();
        let target: { type: string; id: string };
        let previous: Record<string, unknown>;
        let financialImpact = "NONE";
        if (input.type === "VOID_BID") {
          if (input.bidSequence === undefined) reject("INVALID_STATE_TRANSITION", "BID_SEQUENCE_REQUIRED");
          const bids = await tx.$queryRaw<{ id: string; bidder_id: string | null; amount_minor: bigint; lot_sequence: bigint; public_sequence: bigint | null; voided: boolean }[]>`
            SELECT b.id, b.bidder_id, b.amount_minor, b.lot_sequence, e.public_sequence, (b.voided_by_correction_id IS NOT NULL) AS voided
              FROM bid b JOIN auction_event e ON e.lot_id = b.lot_id AND e.sequence = b.lot_sequence WHERE b.lot_id = ${ref.lotId}::uuid`;
          const t = bids.find((b) => b.public_sequence !== null && Number(b.public_sequence) === input.bidSequence);
          if (!t || t.voided) reject("INVALID_STATE_TRANSITION", "BID_NOT_FOUND_OR_ALREADY_VOID");
          const remaining = bids.filter((b) => !b.voided && b.id !== t.id).map((b) => ({ id: b.id, bidderId: b.bidder_id, amountMinor: b.amount_minor, lotSequence: b.lot_sequence }));
          const reactivatable = await tx.$queryRaw<{ id: string; bidder_id: string; max_minor: bigint; kind: "MAXIMUM" | "FIXED"; source: string; priority_sequence: bigint; version: number }[]>`
            SELECT id, bidder_id, max_minor, kind::text AS kind, source::text AS source, priority_sequence, version FROM proxy_instruction
             WHERE lot_id = ${ref.lotId}::uuid AND status = 'EXHAUSTED' AND ended_sequence >= ${t.lot_sequence} ORDER BY priority_sequence`;
          previous = { leaderBidderId: snap.leaderBidderId, currentPriceMinor: snap.currentPriceMinor?.toString() ?? null, voidedBidSequence: input.bidSequence };
          engine.voidBid({ id: t.id, lotSequence: t.lot_sequence, bidderId: t.bidder_id }, remaining, reactivatable.map((r): InstructionState => ({ id: r.id, bidderId: r.bidder_id, maxMinor: r.max_minor, kind: r.kind, source: r.source as BidSource, prioritySequence: r.priority_sequence, version: r.version })), reason);
          target = { type: "bid", id: t.id };
        } else {
          const award = await tx.auctionAward.findFirst({ where: { lotId: ref.lotId, status: "AWAITING_SETTLEMENT" }, select: { id: true, hammerMinor: true, winnerBidderId: true } });
          if (!award) reject("INVALID_STATE_TRANSITION", "NO_ACTIVE_AWARD");
          previous = { status: snap.status, awardId: award.id, hammerMinor: award.hammerMinor.toString(), winnerBidderId: award.winnerBidderId };
          engine.voidAward(reason);
          target = { type: "award", id: award.id };
          // No invoice or payment exists in package 03; the void is flagged for the package-06
          // settlement workflow instead of silently changing an obligation.
          financialImpact = "SETTLEMENT_REVIEW_REQUIRED";
        }
        const out = engine.result();
        await this.persist(tx, cmd, exec, out, actorUserId);
        const event = out.events.find((e) => e.type === "AdministrativeCorrectionRecorded")!;
        await tx.administrativeCorrection.create({
          data: { id: correctionId, houseId: ref.houseId, auctionId: ref.auctionId, lotId: ref.lotId, actorUserId, commandId: cmd.id, correctionType: input.type, targetType: target.type, targetId: target.id, reason, previousState: previous as Prisma.InputJsonValue, correctedState: { leaderBidderId: out.state.leaderBidderId, currentPriceMinor: out.state.currentPriceMinor?.toString() ?? null, status: out.state.status }, financialImpact, eventId: event.id },
        });
        if (target.type === "bid") await tx.$executeRaw`UPDATE bid SET voided_by_correction_id = ${correctionId}::uuid WHERE id = ${target.id}::uuid`;
        else await tx.$executeRaw`UPDATE auction_award SET status = 'VOIDED', voided_by_correction_id = ${correctionId}::uuid WHERE id = ${target.id}::uuid`;
        await this.postCheckLimits(tx, ref, rules, out, elig, null);
        return { commandId: cmd.id, commandType: cmd.spec.commandType, outcome: "ACCEPTED", code: null, replayed: false, runState: exec.runState, lot: await this.manageLot(tx, ref, Boolean(input.confidential)) };
      },
      async (tx, rejection, cmd) => ({ commandId: cmd.id, commandType: cmd.spec.commandType, outcome: "REJECTED", code: rejection.code, replayed: false, runState: (await tx.auction.findUniqueOrThrow({ where: { id: ref.auctionId }, select: { runState: true } })).runState, lot: await this.manageLot(tx, ref, Boolean(input.confidential)) }),
    );
  }

  /* ================================================================== */
  /* Staff view                                                          */
  /* ================================================================== */

  async manageLot(db: Tx | PrismaService["client"], ref: LotRef, confidential: boolean): Promise<ManageLotEngineDto> {
    const info = await this.queries.execInfo(db, ref.auctionId);
    const [row] = await this.queries.lotRows(db, ref.auctionId, { lotId: ref.lotId, publishedOnly: false });
    return (await this.manageLots(db, ref.auctionId, [row!], info, confidential))[0]!;
  }

  async manageLots(db: Tx | PrismaService["client"], auctionId: string, rows: Awaited<ReturnType<EngineQueries["lotRows"]>>, info: Awaited<ReturnType<EngineQueries["execInfo"]>>, confidential: boolean): Promise<ManageLotEngineDto[]> {
    const lotIds = rows.map((r) => r.lot_id);
    const instr = confidential && lotIds.length ? await db.proxyInstruction.findMany({ where: { lotId: { in: lotIds }, status: "ACTIVE" }, orderBy: { prioritySequence: "asc" }, select: { lotId: true, maxMinor: true, kind: true, source: true, prioritySequence: true, bidder: { select: { id: true, name: true } } } }) : [];
    const leaderIds = [...new Set(rows.map((r) => r.leader_bidder_id).filter((x): x is string => !!x))];
    const leaders = confidential && leaderIds.length ? await db.user.findMany({ where: { id: { in: leaderIds } }, select: { id: true, name: true } }) : [];
    const leaderBy = new Map(leaders.map((u) => [u.id, u]));
    return rows.map((r) => {
      const snap = this.queries.toSnapshot(r, info.rules, info.runState, info.now);
      const base = this.queries.publicLot(snap, info.rules, info.now, r.updated_at);
      const dto: ManageLotEngineDto = { ...base, lotId: r.lot_id, title: r.title, privateSequence: Number(r.sequence ?? 0n) };
      if (confidential) {
        dto.reservePrice = r.reserve_price_minor === null ? null : { amountMinor: r.reserve_price_minor.toString(), currency: r.currency };
        dto.reserveMet = r.reserve_met ?? true;
        dto.leader = r.leader_bidder_id ? { userId: r.leader_bidder_id, name: leaderBy.get(r.leader_bidder_id)?.name ?? "" } : null;
        dto.activeInstructions = instr.filter((i) => i.lotId === r.lot_id).map((i) => ({ bidder: { userId: i.bidder.id, name: i.bidder.name }, max: { amountMinor: i.maxMinor.toString(), currency: r.currency }, kind: i.kind, source: i.source, prioritySequence: Number(i.prioritySequence) }));
      }
      return dto;
    });
  }
}
