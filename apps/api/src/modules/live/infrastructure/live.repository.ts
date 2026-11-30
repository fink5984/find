/**
 * PostgreSQL access of the live studio.
 *
 * Global lock order (extends the Phase 03 order, never reversed):
 *   0. live_session row        FOR UPDATE (operator commands, queue, control, broadcast status)
 *                              FOR SHARE  (telephone bids)
 *   1-6. the engine's own order (idempotency, auction advisory lock, execution, lot, bidders, exposure)
 * Engine bids from buyers never take the session lock, so the live layer adds no contention to
 * online bidding. Locks are taken with single-table statements and state is re-read in a new
 * statement (READ COMMITTED lock-then-read, see CONCURRENCY_STRATEGY.md).
 *
 * Session events are appended in the same transaction as the change they describe and announced
 * with pg_notify, which PostgreSQL delivers only on COMMIT (never for rolled-back changes). A
 * missed notification costs latency only: clients detect sequence gaps and reload the snapshot.
 */
import { Prisma } from "@find/db";
import { uuidv7 } from "../../auction-engine/infrastructure/ids.js";
import type { Tx } from "../../auction-engine/infrastructure/engine.repository.js";
import type { LotState, QueueItem } from "../domain/live-domain.js";

export const LIVE_CHANNEL = "find_live";

export interface SessionRow {
  id: string;
  house_id: string;
  auction_id: string;
  kind: "PRODUCTION" | "REHEARSAL" | "SIMULATION";
  prep_status: "PREPARING" | "READY";
  current_lot_id: string | null;
  auto_advance_seconds: number | null;
  broadcast_failure_policy: string;
  public_bid_sources: boolean;
  sequence: bigint;
  state_version: bigint;
  run_state: "UPCOMING" | "PRE_BIDDING" | "OPEN" | "PAUSED" | "CLOSED" | "CANCELLED";
  now: Date;
}

export interface LeaseRow {
  holder_user_id: string | null;
  holder_client_id: string | null;
  expires_at: Date | null;
  version: number;
}

/** Locks the session row, then reads it (and the auction run state) in a new statement. */
export async function lockSession(tx: Tx, sessionId: string, mode: "UPDATE" | "SHARE"): Promise<SessionRow | null> {
  const locked = mode === "UPDATE" ? await tx.$queryRaw<{ id: string }[]>`SELECT id FROM live_session WHERE id = ${sessionId}::uuid FOR UPDATE` : await tx.$queryRaw<{ id: string }[]>`SELECT id FROM live_session WHERE id = ${sessionId}::uuid FOR SHARE`;
  if (!locked.length) return null;
  return readSession(tx, sessionId);
}

export async function readSession(db: Tx | Prisma.TransactionClient | { $queryRaw: Tx["$queryRaw"] }, sessionId: string): Promise<SessionRow | null> {
  const rows = await (db as Tx).$queryRaw<SessionRow[]>`
    SELECT s.id, s.house_id, s.auction_id, s.kind::text AS kind, s.prep_status::text AS prep_status, s.current_lot_id,
           s.auto_advance_seconds, s.broadcast_failure_policy, s.public_bid_sources, s.sequence, s.state_version,
           a.run_state::text AS run_state, now() AS now
      FROM live_session s JOIN auction a ON a.id = s.auction_id
     WHERE s.id = ${sessionId}::uuid`;
  return rows[0] ?? null;
}

export async function readLease(tx: Tx, sessionId: string): Promise<LeaseRow> {
  const rows = await tx.$queryRaw<LeaseRow[]>`SELECT holder_user_id, holder_client_id, expires_at, version FROM live_operator_lease WHERE session_id = ${sessionId}::uuid`;
  return rows[0] ?? { holder_user_id: null, holder_client_id: null, expires_at: null, version: 0 };
}

export async function writeLease(tx: Tx, sessionId: string, lease: { holderUserId: string | null; holderClientId: string | null; expiresAt: Date | null; version: number }, renewOnly = false): Promise<void> {
  await tx.$executeRaw`
    UPDATE live_operator_lease
       SET holder_user_id = ${lease.holderUserId}::uuid, holder_client_id = ${lease.holderClientId},
           expires_at = ${lease.expiresAt}::timestamptz, version = ${lease.version},
           renewed_at = CASE WHEN ${lease.holderUserId}::uuid IS NULL THEN NULL ELSE now() END,
           acquired_at = CASE WHEN ${renewOnly}::boolean THEN acquired_at WHEN ${lease.holderUserId}::uuid IS NULL THEN NULL ELSE now() END
     WHERE session_id = ${sessionId}::uuid`;
}

/**
 * Appends a session event (sequence + state version bump) and announces it after commit.
 * The caller must hold the session row lock (FOR UPDATE).
 */
export async function appendLiveEvent(tx: Tx, s: { id: string; house_id: string }, type: string, visibility: "PUBLIC" | "STAFF", actorUserId: string | null, payload: Record<string, unknown> = {}): Promise<bigint> {
  const up = await tx.$queryRaw<{ sequence: bigint }[]>`
    UPDATE live_session SET sequence = sequence + 1, state_version = state_version + 1, updated_at = now()
     WHERE id = ${s.id}::uuid RETURNING sequence`;
  const sequence = up[0]!.sequence;
  const id = uuidv7();
  await tx.$executeRaw`
    INSERT INTO live_session_event (id, session_id, house_id, sequence, event_type, visibility, actor_user_id, payload)
    VALUES (${id}::uuid, ${s.id}::uuid, ${s.house_id}::uuid, ${sequence}, ${type}, ${visibility}, ${actorUserId}::uuid, ${JSON.stringify(payload)}::jsonb)`;
  await tx.$executeRaw`SELECT pg_notify(${LIVE_CHANNEL}, ${id})`;
  return sequence;
}

export async function loadQueue(db: { $queryRaw: Tx["$queryRaw"] }, sessionId: string): Promise<(QueueItem & { title: string })[]> {
  return (db as Tx).$queryRaw<(QueueItem & { title: string })[]>`
    SELECT q.lot_id AS "lotId", l.lot_number AS "lotNumber", q.position, q.state::text AS state, l.status::text AS "lotStatus", l.title
      FROM live_queue_entry q JOIN lot l ON l.id = q.lot_id
     WHERE q.session_id = ${sessionId}::uuid
     ORDER BY q.position`;
}

/** Rewrites queue positions/states (two steps so the unique (session, position) never collides). */
export async function writeQueue(tx: Tx, sessionId: string, items: readonly QueueItem[]): Promise<void> {
  await tx.$executeRaw`UPDATE live_queue_entry SET position = position + 1000000 WHERE session_id = ${sessionId}::uuid`;
  for (const i of items) {
    await tx.$executeRaw`UPDATE live_queue_entry SET position = ${i.position}, state = ${i.state}::live_queue_state, updated_at = now() WHERE session_id = ${sessionId}::uuid AND lot_id = ${i.lotId}::uuid`;
  }
}

export async function setQueueState(tx: Tx, sessionId: string, lotId: string, state: "PENDING" | "SKIPPED" | "ACTIVE" | "DONE"): Promise<void> {
  await tx.$executeRaw`UPDATE live_queue_entry SET state = ${state}::live_queue_state, updated_at = now() WHERE session_id = ${sessionId}::uuid AND lot_id = ${lotId}::uuid`;
}

export async function lotStatusOf(tx: Tx, lotId: string): Promise<LotState | null> {
  const r = await tx.$queryRaw<{ status: LotState }[]>`SELECT status::text AS status FROM lot WHERE id = ${lotId}::uuid`;
  return r[0]?.status ?? null;
}

export const sql = Prisma.sql;
