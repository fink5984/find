/**
 * Raw-SQL persistence for the auction engine. Every function takes the transaction client of the
 * current command; nothing here opens its own transaction.
 *
 * LOCK ORDER (docs/CONCURRENCY_STRATEGY.md) — every command acquires locks in this order only:
 *   1. auction_command idempotency key (unique index, via INSERT … ON CONFLICT)
 *   2. auction lock     advisory xact lock (NS_AUCTION, auction): SHARED for lot/bid commands,
 *                       EXCLUSIVE for auction transitions, LIVE lot opening and rules changes
 *   3. lot_bidding_state row(s)  FOR UPDATE (several lots: ascending lot_id)
 *   4. bidder locks     advisory xact lock (NS_BIDDER, user) SHARED, ascending key — the
 *                       approval/limit/deactivation paths take it EXCLUSIVE
 *   5. bidder_exposure rows      FOR UPDATE (upsert), ascending bidder_id
 *
 * Why advisory locks for 2 and 4: they live in PostgreSQL's heavyweight lock manager, which queues
 * fairly — a waiting EXCLUSIVE request blocks newer SHARED requests. Row-level FOR SHARE locks do
 * not: under continuous bidding an auctioneer's PAUSE (or a suspension) could starve. Measured
 * before this change in the concurrency suite (the PAUSE only committed after bidding stopped).
 * Writes (bids, instructions, events, outbox, award) touch rows nobody else locks first.
 *
 * READ COMMITTED subtlety: when `SELECT … FOR UPDATE/SHARE` has to wait, PostgreSQL re-checks
 * only the LOCKED row; columns read through a JOIN still come from the statement's original
 * snapshot. Therefore every lock is taken with a single-table statement and the state is read by
 * a SEPARATE statement afterwards (fresh snapshot that includes the transaction that held the
 * lock). Reading lot.status / auction.run_state in the locking statement would let a bid that
 * waited behind CLOSE or PAUSE see the stale OPEN state.
 */
import type { LotOutcome } from "@find/contracts";
import { Prisma } from "@find/db";
import type { EngineResult, InstructionState, LotSnapshot } from "../domain/lot-engine.js";
import type { AuctionRunState, LotState } from "../domain/state-machine.js";
import { uuidv7 } from "./ids.js";

export type Tx = Prisma.TransactionClient;

export interface ExecutionRow {
  auctionId: string;
  houseId: string;
  ruleVersionId: string;
  sequence: bigint;
  publicSequence: bigint;
  stateVersion: bigint;
  runState: AuctionRunState;
  format: "LIVE" | "TIMED";
  currency: string;
  isExternalHistorical: boolean;
  isSandbox: boolean;
  publicationStatus: string;
  biddingStartedAt: Date | null;
  now: Date;
}

/** Advisory-lock namespaces (first key of the two-int form). */
export const NS_AUCTION = 470_301;
export const NS_BIDDER = 470_302;

/** Lock 2: the auction (shared for lot/bid commands, exclusive for auction-level changes). */
export async function lockAuction(tx: Tx, auctionId: string, mode: "SHARE" | "UPDATE"): Promise<void> {
  // $executeRaw: the lock functions return void, which a row-returning query cannot deserialize.
  if (mode === "SHARE") await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(${NS_AUCTION}::int, hashtext(${auctionId}))`;
  else await tx.$executeRaw`SELECT pg_advisory_xact_lock(${NS_AUCTION}::int, hashtext(${auctionId}))`;
}

/** Lock 4: bidders, shared, in ascending key order (deadlock-free with the exclusive paths). */
export async function lockBiddersShared(tx: Tx, bidderIds: string[]): Promise<void> {
  const ids = [...new Set(bidderIds)];
  if (!ids.length) return;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(${NS_BIDDER}::int, k) FROM (SELECT DISTINCT hashtext(x) AS k FROM unnest(${ids}::text[]) AS x) keys ORDER BY k`;
}

/** Exclusive bidder lock for approval, limit and account changes (participation / identity). */
export async function lockBidderExclusive(tx: Tx, userId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${NS_BIDDER}::int, hashtext(${userId}))`;
}

export async function lockExecution(tx: Tx, auctionId: string, mode: "SHARE" | "UPDATE"): Promise<ExecutionRow | null> {
  await lockAuction(tx, auctionId, mode);
  const rows = await tx.$queryRaw<
    {
      auction_id: string;
      house_id: string;
      rule_version_id: string;
      sequence: bigint;
      public_sequence: bigint;
      state_version: bigint;
      run_state: AuctionRunState;
      format: "LIVE" | "TIMED";
      currency: string;
      is_external_historical: boolean;
      is_sandbox: boolean;
      publication_status: string;
      bidding_started_at: Date | null;
      now: Date;
    }[]
  >`SELECT e.auction_id, e.house_id, e.rule_version_id, e.sequence, e.public_sequence, e.state_version, e.bidding_started_at,
           a.run_state::text AS run_state, a.format::text AS format, a.currency, a.is_external_historical, a.is_sandbox,
           a.publication_status::text AS publication_status, now() AS now
      FROM auction_execution e JOIN auction a ON a.id = e.auction_id
     WHERE e.auction_id = ${auctionId}::uuid`;
  const r = rows[0];
  if (!r) return null;
  return {
    auctionId: r.auction_id,
    houseId: r.house_id,
    ruleVersionId: r.rule_version_id,
    sequence: r.sequence,
    publicSequence: r.public_sequence,
    stateVersion: r.state_version,
    runState: r.run_state,
    format: r.format,
    currency: r.currency,
    isExternalHistorical: r.is_external_historical,
    isSandbox: r.is_sandbox,
    publicationStatus: r.publication_status,
    biddingStartedAt: r.bidding_started_at,
    now: r.now,
  };
}

interface LotRow {
  lot_id: string;
  house_id: string;
  auction_id: string;
  currency: string;
  current_price_minor: bigint | null;
  leader_bidder_id: string | null;
  leading_bid_id: string | null;
  bid_count: number;
  sequence: bigint;
  public_sequence: bigint;
  state_version: bigint;
  reserve_met: boolean;
  outcome: LotOutcome | null;
  closing_stage: number;
  lot_status: LotState;
  lot_number: string;
  starting_price_minor: bigint;
  reserve_price_minor: bigint | null;
  leading_bid_sequence: bigint | null;
}

async function selectLotForUpdate(tx: Tx, lotId: string): Promise<LotRow | null> {
  const locked = await tx.$queryRaw<{ lot_id: string }[]>`SELECT lot_id FROM lot_bidding_state WHERE lot_id = ${lotId}::uuid FOR UPDATE`;
  if (!locked.length) return null;
  const rows = await tx.$queryRaw<LotRow[]>`
    SELECT s.lot_id, s.house_id, s.auction_id, s.currency, s.current_price_minor, s.leader_bidder_id, s.leading_bid_id,
           s.bid_count, s.sequence, s.public_sequence, s.state_version, s.reserve_met, s.outcome::text AS outcome, s.closing_stage,
           l.status::text AS lot_status, l.lot_number, l.starting_price_minor, l.reserve_price_minor,
           b.lot_sequence AS leading_bid_sequence
      FROM lot_bidding_state s
      JOIN lot l ON l.id = s.lot_id
      LEFT JOIN bid b ON b.id = s.leading_bid_id
     WHERE s.lot_id = ${lotId}::uuid`;
  return rows[0] ?? null;
}

/** Creates missing lot_bidding_state rows (idempotent) for one lot or every lot of an auction. */
export async function ensureLotStates(tx: Tx, auctionId: string, lotId?: string): Promise<void> {
  const filter = lotId ? Prisma.sql`AND l.id = ${lotId}::uuid` : Prisma.empty;
  await tx.$executeRaw`
    INSERT INTO lot_bidding_state (lot_id, house_id, auction_id, currency, reserve_met)
    SELECT l.id, l.house_id, l.auction_id, a.currency, (l.reserve_price_minor IS NULL OR l.reserve_price_minor <= 0)
      FROM lot l JOIN auction a ON a.id = l.auction_id
     WHERE l.auction_id = ${auctionId}::uuid ${filter}
    ON CONFLICT (lot_id) DO NOTHING`;
}

/** Locks the lot's bidding state (creating it on first use) and loads its ACTIVE instructions. */
export async function lockLot(tx: Tx, lotId: string, auctionId: string, auctionState: AuctionRunState): Promise<LotSnapshot | null> {
  let row = await selectLotForUpdate(tx, lotId);
  if (!row) {
    await ensureLotStates(tx, auctionId, lotId);
    row = await selectLotForUpdate(tx, lotId);
    if (!row) return null;
  }
  if (row.auction_id !== auctionId) return null;
  const instructions = await tx.$queryRaw<{ id: string; bidder_id: string; max_minor: bigint; kind: "MAXIMUM" | "FIXED"; source: string; priority_sequence: bigint; version: number }[]>`
    SELECT id, bidder_id, max_minor, kind::text AS kind, source::text AS source, priority_sequence, version
      FROM proxy_instruction WHERE lot_id = ${lotId}::uuid AND status = 'ACTIVE'
     ORDER BY priority_sequence, id`;
  return {
    lotId: row.lot_id,
    lotNumber: row.lot_number,
    auctionId: row.auction_id,
    houseId: row.house_id,
    currency: row.currency,
    status: row.lot_status,
    auctionState,
    startingPriceMinor: row.starting_price_minor,
    reserveMinor: row.reserve_price_minor,
    currentPriceMinor: row.current_price_minor,
    leaderBidderId: row.leader_bidder_id,
    leadingBidId: row.leading_bid_id,
    leadingBidSequence: row.leading_bid_sequence,
    bidCount: row.bid_count,
    sequence: row.sequence,
    publicSequence: row.public_sequence,
    stateVersion: row.state_version,
    reserveMet: row.reserve_met,
    outcome: row.outcome,
    closingStage: row.closing_stage,
    instructions: instructions.map(
      (i): InstructionState => ({ id: i.id, bidderId: i.bidder_id, maxMinor: i.max_minor, kind: i.kind, source: i.source as InstructionState["source"], prioritySequence: i.priority_sequence, version: i.version }),
    ),
  };
}

export interface EligibilityRow {
  userId: string;
  userActive: boolean;
  emailVerified: boolean;
  registration: { status: "PENDING" | "INFO_REQUESTED" | "APPROVED" | "DECLINED" | "SUSPENDED" | "REVOKED" | "WITHDRAWN"; biddingLimitMinor: bigint | null; perLotLimitMinor: bigint | null } | null;
}

/**
 * Locks (shared bidder locks, ascending) and reads the registrations and accounts of every bidder
 * whose eligibility the command evaluates, so a concurrent suspension, revocation, limit change or
 * deactivation commits strictly before (and is seen) or after (and waits for) this command.
 */
export async function loadEligibility(tx: Tx, auctionId: string, bidderIds: string[]): Promise<Map<string, EligibilityRow>> {
  const ids = [...new Set(bidderIds)].sort();
  const out = new Map<string, EligibilityRow>();
  if (ids.length === 0) return out;
  // Lock 4 first; the reads below are new statements, so they see every change committed by an
  // approval/limit/deactivation transaction that held the exclusive lock before us.
  await lockBiddersShared(tx, ids);
  const users = await tx.$queryRaw<{ id: string; status: string; email_verified: boolean; reg_status: string | null; bidding_limit_minor: bigint | null; per_lot_limit_minor: bigint | null }[]>`
    SELECT u.id, u.status::text AS status, u.email_verified, r.status::text AS reg_status, r.bidding_limit_minor, r.per_lot_limit_minor
      FROM app_user u LEFT JOIN bidder_registration r ON r.user_id = u.id AND r.auction_id = ${auctionId}::uuid
     WHERE u.id = ANY(${ids}::uuid[])`;
  for (const u of users) {
    const r = u.reg_status === null ? null : { status: u.reg_status, bidding_limit_minor: u.bidding_limit_minor, per_lot_limit_minor: u.per_lot_limit_minor };
    out.set(u.id, {
      userId: u.id,
      userActive: u.status === "ACTIVE",
      emailVerified: u.email_verified,
      registration: r ? { status: r.status as NonNullable<EligibilityRow["registration"]>["status"], biddingLimitMinor: r.bidding_limit_minor, perLotLimitMinor: r.per_lot_limit_minor } : null,
    });
  }
  return out;
}

/** Locks (creating if needed) the exposure rows of the given bidders, in ascending order. */
export async function lockExposures(tx: Tx, auctionId: string, houseId: string, bidderIds: string[]): Promise<void> {
  for (const id of [...new Set(bidderIds)].sort()) {
    await tx.$executeRaw`
      INSERT INTO bidder_exposure (auction_id, bidder_id, house_id) VALUES (${auctionId}::uuid, ${id}::uuid, ${houseId}::uuid)
      ON CONFLICT (auction_id, bidder_id) DO UPDATE SET lock_version = bidder_exposure.lock_version + 1, updated_at = now()`;
  }
}

/**
 * Commitment of a bidder on every lot of the auction except `excludeLotId`
 * (docs/BIDDING_RULES.md#exposure): per lot max(active maximum, leading price) for lots in play,
 * plus the hammer price of lots sold to the bidder. Run while the bidder's exposure row is locked.
 */
export async function commitment(tx: Tx, auctionId: string, bidderId: string, excludeLotId: string | null): Promise<bigint> {
  const exclude = excludeLotId ? Prisma.sql`AND s.lot_id <> ${excludeLotId}::uuid` : Prisma.empty;
  const rows = await tx.$queryRaw<{ total: bigint }[]>`
    WITH mine AS (
      SELECT lot_id FROM lot_bidding_state WHERE auction_id = ${auctionId}::uuid AND leader_bidder_id = ${bidderId}::uuid
      UNION
      SELECT lot_id FROM proxy_instruction WHERE auction_id = ${auctionId}::uuid AND bidder_id = ${bidderId}::uuid AND status = 'ACTIVE'
    )
    SELECT COALESCE(SUM(GREATEST(COALESCE(pi.max_minor, 0), CASE WHEN s.leader_bidder_id = ${bidderId}::uuid THEN s.current_price_minor ELSE 0 END)), 0)::bigint AS total
      FROM mine m
      JOIN lot_bidding_state s ON s.lot_id = m.lot_id
      JOIN lot l ON l.id = s.lot_id
      LEFT JOIN proxy_instruction pi ON pi.lot_id = s.lot_id AND pi.bidder_id = ${bidderId}::uuid AND pi.status = 'ACTIVE'
     WHERE (l.status IN ('PRE_BIDDING', 'OPEN', 'PAUSED', 'CLOSING') OR (l.status = 'SOLD' AND s.leader_bidder_id = ${bidderId}::uuid)) ${exclude}`;
  return rows[0]?.total ?? 0n;
}

export interface PersistContext {
  commandId: string;
  actorUserId: string | null;
  correlationId: string | null;
  receivedAt: Date;
  acceptedAt: Date;
  ruleVersionId: string;
}

/**
 * Writes one LotEngine result atomically (inside the caller's transaction): instructions, bids,
 * instruction history, events + outbox rows, award, then the lot state and lot status.
 * Returns the ids of the written events (for the in-process outbox kick).
 */
export async function persistLotResult(tx: Tx, ctx: PersistContext, r: EngineResult): Promise<string[]> {
  if (!r.changed) return [];
  const s = r.state;

  const creates = r.instructionOps.filter((o) => o.op === "create");
  if (creates.length) {
    await tx.proxyInstruction.createMany({
      data: creates.map((o) => ({ id: o.id, houseId: s.houseId, auctionId: s.auctionId, lotId: s.lotId, bidderId: o.bidderId, kind: o.kind, source: o.source, maxMinor: o.maxMinor, currency: s.currency, prioritySequence: o.prioritySequence, createdCommandId: ctx.commandId })),
    });
  }
  for (const o of r.instructionOps) {
    if (o.op !== "update") continue;
    const created = creates.some((c) => c.id === o.id);
    const n = await tx.$executeRaw`
      UPDATE proxy_instruction SET
        max_minor = COALESCE(${o.maxMinor ?? null}::bigint, max_minor),
        priority_sequence = COALESCE(${o.prioritySequence ?? null}::bigint, priority_sequence),
        status = COALESCE(${o.status ?? null}::proxy_instruction_status, status),
        ended_sequence = CASE WHEN ${o.status ?? null}::text IS NULL THEN ended_sequence ELSE ${o.endedSequence ?? null}::bigint END,
        version = version + 1, updated_at = now()
      WHERE id = ${o.id}::uuid AND (${created}::boolean OR version = ${o.expectedVersion}::int)`;
    if (n !== 1) throw new Error("ENGINE_INVARIANT: proxy instruction changed outside the lot lock");
  }
  if (r.bids.length) {
    await tx.bid.createMany({
      data: r.bids.map((b) => ({
        id: b.id,
        houseId: s.houseId,
        auctionId: s.auctionId,
        lotId: s.lotId,
        bidderId: b.bidderId,
        amountMinor: b.amountMinor,
        currency: s.currency,
        bidType: b.bidType,
        source: b.source,
        lotSequence: b.lotSequence,
        commandId: ctx.commandId,
        proxyInstructionId: b.instructionId,
        ruleVersionId: ctx.ruleVersionId,
        receivedAt: ctx.receivedAt,
        acceptedAt: ctx.acceptedAt,
      })),
    });
  }
  if (r.history.length) {
    await tx.proxyInstructionHistory.createMany({
      data: r.history.map((h) => ({ id: uuidv7(), houseId: s.houseId, instructionId: h.instructionId, action: h.action, previousMaxMinor: h.previousMaxMinor, newMaxMinor: h.newMaxMinor, statusAfter: h.statusAfter, commandId: ctx.commandId, lotSequence: h.lotSequence })),
    });
  }
  await insertEvents(
    tx,
    r.events.map((e) => ({ ...e, houseId: s.houseId, auctionId: s.auctionId, lotId: s.lotId, stateVersion: s.stateVersion })),
    ctx,
  );
  if (r.award) {
    await tx.auctionAward.create({
      data: { id: r.award.id, houseId: s.houseId, auctionId: s.auctionId, lotId: s.lotId, winnerBidderId: r.award.winnerBidderId, winningBidId: r.award.winningBidId, hammerMinor: r.award.hammerMinor, currency: s.currency, closureEventId: r.award.closureEventId, ruleVersionId: ctx.ruleVersionId, closedAt: ctx.acceptedAt, belowReserveOverride: r.award.belowReserveOverride },
    });
  }

  const statusChanged = s.status !== r.before.status;
  const finalNow = statusChanged && ["SOLD", "UNSOLD", "WITHDRAWN", "CANCELLED"].includes(s.status);
  const n = await tx.$executeRaw`
    UPDATE lot_bidding_state SET
      current_price_minor = ${s.currentPriceMinor}::bigint, leader_bidder_id = ${s.leaderBidderId}::uuid, leading_bid_id = ${s.leadingBidId}::uuid,
      bid_count = ${s.bidCount}, sequence = ${s.sequence}, public_sequence = ${s.publicSequence}, state_version = ${s.stateVersion},
      reserve_met = ${s.reserveMet}, outcome = ${s.outcome}::lot_outcome, closing_stage = ${s.closingStage}::smallint,
      opened_at = CASE WHEN ${statusChanged && s.status === "OPEN"}::boolean AND opened_at IS NULL THEN ${ctx.acceptedAt}::timestamptz ELSE opened_at END,
      closing_started_at = CASE WHEN ${statusChanged && s.status === "CLOSING"}::boolean THEN ${ctx.acceptedAt}::timestamptz ELSE closing_started_at END,
      closed_at = CASE WHEN ${finalNow}::boolean THEN ${ctx.acceptedAt}::timestamptz WHEN ${statusChanged && s.status === "OPEN"}::boolean THEN NULL ELSE closed_at END,
      updated_at = now()
    WHERE lot_id = ${s.lotId}::uuid AND state_version = ${r.before.stateVersion}`;
  if (n !== 1) throw new Error("ENGINE_INVARIANT: lot state changed outside the lot lock");
  if (statusChanged) await tx.$executeRaw`UPDATE lot SET status = ${s.status}::lot_status, updated_at = now() WHERE id = ${s.lotId}::uuid`;
  return r.events.map((e) => e.id);
}

export interface EventInsert {
  id: string;
  houseId: string;
  auctionId: string;
  lotId: string | null;
  type: string;
  sequence: bigint;
  publicSequence: bigint | null;
  stateVersion: bigint;
  visibility: "PUBLIC" | "PRIVATE";
  subjectBidderId: string | null;
  publicPayload: Record<string, unknown> | null;
  privatePayload: Record<string, unknown>;
}

/** Appends events and their outbox rows (same transaction as the state change they describe). */
export async function insertEvents(tx: Tx, events: EventInsert[], ctx: Pick<PersistContext, "actorUserId" | "correlationId" | "commandId" | "acceptedAt">): Promise<void> {
  if (!events.length) return;
  await tx.auctionEvent.createMany({
    data: events.map((e) => ({
      id: e.id,
      houseId: e.houseId,
      auctionId: e.auctionId,
      lotId: e.lotId,
      eventType: e.type,
      sequence: e.sequence,
      publicSequence: e.publicSequence,
      stateVersion: e.stateVersion,
      visibility: e.visibility,
      actorUserId: ctx.actorUserId,
      subjectBidderId: e.subjectBidderId,
      correlationId: ctx.correlationId,
      causationId: ctx.commandId,
      occurredAt: ctx.acceptedAt,
      publicPayload: (e.publicPayload ?? undefined) as Prisma.InputJsonValue | undefined,
      privatePayload: e.privatePayload as Prisma.InputJsonValue,
    })),
  });
  await tx.outboxMessage.createMany({
    data: events.map((e) => ({ id: uuidv7(), eventId: e.id, houseId: e.houseId, auctionId: e.auctionId, lotId: e.lotId, partitionKey: e.lotId ? `lot:${e.lotId}` : `auction:${e.auctionId}`, sequence: e.sequence })),
  });
}

/**
 * Catalogue edits that touch execution-relevant lot fields (status, starting price, reserve)
 * take the SAME locks as engine commands, in the same order (exec FOR SHARE → lot states FOR
 * UPDATE ascending), so an edit can never interleave with a bid, a pre-bidding transition or a
 * lot opening. Returns the execution facts the caller must check.
 */
export async function lockForCatalogEdit(tx: Tx, auctionId: string, lotIds: string[]): Promise<{ runState: AuctionRunState; lots: Map<string, { sequence: bigint; status: LotState }> }> {
  await lockAuction(tx, auctionId, "SHARE");
  const ids = [...new Set(lotIds)].sort();
  const run = await tx.$queryRaw<{ run_state: AuctionRunState }[]>`SELECT run_state::text AS run_state FROM auction WHERE id = ${auctionId}::uuid`;
  const lots = new Map<string, { sequence: bigint; status: LotState }>();
  if (ids.length) {
    await tx.$executeRaw`
      INSERT INTO lot_bidding_state (lot_id, house_id, auction_id, currency, reserve_met)
      SELECT l.id, l.house_id, l.auction_id, a.currency, (l.reserve_price_minor IS NULL OR l.reserve_price_minor <= 0)
        FROM lot l JOIN auction a ON a.id = l.auction_id
       WHERE l.auction_id = ${auctionId}::uuid AND l.id = ANY(${ids}::uuid[]) AND NOT a.is_external_historical
      ON CONFLICT (lot_id) DO NOTHING`;
    await tx.$queryRaw`SELECT lot_id FROM lot_bidding_state WHERE lot_id = ANY(${ids}::uuid[]) ORDER BY lot_id FOR UPDATE`;
    const rows = await tx.$queryRaw<{ lot_id: string; sequence: bigint; status: LotState }[]>`
      SELECT s.lot_id, s.sequence, l.status::text AS status FROM lot_bidding_state s JOIN lot l ON l.id = s.lot_id
       WHERE s.lot_id = ANY(${ids}::uuid[])`;
    for (const r of rows) lots.set(r.lot_id, { sequence: r.sequence, status: r.status });
  }
  return { runState: run[0]?.run_state ?? "UPCOMING", lots };
}
