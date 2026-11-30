/**
 * Live studio domain (package 04): pure and deterministic, no I/O and no clock of its own.
 *
 * The live layer never decides prices, bids, leaders, reserves or closure. Every financial or
 * execution change is ONE Phase 03 engine command (COMMAND_MAP). This module only decides:
 *   - the presented session status (derived from the engine's auction run state),
 *   - operator control lease transitions,
 *   - execution-queue ordering (never catalogue numbering).
 */
import type { AuctionEngineCommand, LiveCommand, LiveControlAction, LiveQueueState, LiveSessionStatus, LotEngineCommand, Permission } from "@find/contracts";

export type AuctionRunState = "UPCOMING" | "PRE_BIDDING" | "OPEN" | "PAUSED" | "CLOSED" | "CANCELLED";
export type LotState = "QUEUED" | "PRE_BIDDING" | "OPEN" | "PAUSED" | "CLOSING" | "SOLD" | "UNSOLD" | "WITHDRAWN" | "CANCELLED";

export const FINAL_LOT_STATES: readonly LotState[] = ["SOLD", "UNSOLD", "WITHDRAWN", "CANCELLED"];
export const LIVE_LOT_STATES: readonly LotState[] = ["OPEN", "PAUSED", "CLOSING"];

/** Session status: preparation state until the engine runs, then the engine's run state. */
export function deriveStatus(prep: "PREPARING" | "READY" | null, runState: AuctionRunState): LiveSessionStatus {
  switch (runState) {
    case "OPEN":
      return "LIVE";
    case "PAUSED":
      return "PAUSED";
    case "CLOSED":
      return "COMPLETED";
    case "CANCELLED":
      return "CANCELLED";
    default:
      return prep === "READY" ? "READY" : "PREPARING";
  }
}

export type MappedCommand = { kind: "auction"; engine: AuctionEngineCommand } | { kind: "lot"; engine: LotEngineCommand };

/** Each live command is exactly one engine command: no second bidding or state mechanism. */
export const COMMAND_MAP: Record<LiveCommand, MappedCommand> = {
  START: { kind: "auction", engine: "START" },
  PAUSE: { kind: "auction", engine: "PAUSE" },
  RESUME: { kind: "auction", engine: "RESUME" },
  END: { kind: "auction", engine: "COMPLETE" },
  OPEN_LOT: { kind: "lot", engine: "OPEN" },
  GOING_ONCE: { kind: "lot", engine: "BEGIN_CLOSING" },
  GOING_TWICE: { kind: "lot", engine: "GOING_TWICE" },
  SELL: { kind: "lot", engine: "CLOSE" },
  PASS: { kind: "lot", engine: "PASS" },
  WITHDRAW: { kind: "lot", engine: "WITHDRAW" },
  REOPEN: { kind: "lot", engine: "REOPEN" },
};

export const LIVE_COMMAND_PERMISSION: Record<LiveCommand, Permission> = {
  START: "auction.operate",
  PAUSE: "auction.operate",
  RESUME: "auction.operate",
  END: "auction.operate",
  OPEN_LOT: "auction.operate",
  GOING_ONCE: "auction.operate",
  GOING_TWICE: "auction.operate",
  SELL: "auction.operate",
  PASS: "auction.operate",
  WITHDRAW: "auction.operate",
  REOPEN: "auction.correct",
};

/** Commands that act on the current lot (no lotNumber needed). */
export const CURRENT_LOT_COMMANDS: readonly LiveCommand[] = ["GOING_ONCE", "GOING_TWICE", "SELL", "PASS"];

/** Financially significant commands require the lot state version the operator saw. */
export const VERSIONED_COMMANDS: readonly LiveCommand[] = ["SELL", "PASS"];

/* ------------------------------------------------------------------ */
/* Operator control lease                                              */
/* ------------------------------------------------------------------ */

export interface Lease {
  holderUserId: string | null;
  holderClientId: string | null;
  expiresAt: Date | null;
  version: number;
}

export interface LeaseActor {
  userId: string;
  clientId: string;
  canOperate: boolean;
  canSupervise: boolean;
}

export function leaseActive(lease: Lease, now: Date): boolean {
  return lease.holderUserId !== null && lease.expiresAt !== null && lease.expiresAt.getTime() > now.getTime();
}

/**
 * Whether `actor` holds control now. A transferred lease is bound to the new holder's user until
 * that user's first renewal binds it to a browser client.
 */
export function holdsLease(lease: Lease, userId: string, clientId: string, now: Date): boolean {
  if (!leaseActive(lease, now)) return false;
  return lease.holderUserId === userId && (lease.holderClientId === null || lease.holderClientId === clientId);
}

export type LeaseDecision =
  | { ok: true; next: Lease; event: "OperatorControlAcquired" | "OperatorControlRenewed" | "OperatorControlReleased" | "OperatorControlTransferred" | "OperatorControlTakenOver" | null }
  | { ok: false; code: "FORBIDDEN" | "LEASE_HELD" | "NOT_HOLDER" | "INVALID_TARGET" };

export function decideLease(action: LiveControlAction, lease: Lease, actor: LeaseActor, now: Date, ttlSeconds: number, target?: { userId: string; canOperate: boolean }): LeaseDecision {
  if (!actor.canOperate) return { ok: false, code: "FORBIDDEN" };
  const expires = new Date(now.getTime() + ttlSeconds * 1000);
  const mine = holdsLease(lease, actor.userId, actor.clientId, now);
  const free = !leaseActive(lease, now);
  const bump = (holderUserId: string | null, holderClientId: string | null, expiresAt: Date | null): Lease => ({ holderUserId, holderClientId, expiresAt, version: lease.version + 1 });
  switch (action) {
    case "ACQUIRE":
      if (mine) return { ok: true, next: bump(actor.userId, actor.clientId, expires), event: null };
      // The same user may move control to another of their own browser clients; anyone may take
      // an expired (abandoned) lease. Taking a live lease from someone else needs TAKEOVER.
      if (free || lease.holderUserId === actor.userId) return { ok: true, next: bump(actor.userId, actor.clientId, expires), event: "OperatorControlAcquired" };
      return { ok: false, code: "LEASE_HELD" };
    case "RENEW":
      if (mine) return { ok: true, next: bump(actor.userId, actor.clientId, expires), event: lease.holderClientId === null ? "OperatorControlAcquired" : null };
      if (free && lease.holderUserId === actor.userId && lease.holderClientId === actor.clientId) return { ok: true, next: bump(actor.userId, actor.clientId, expires), event: "OperatorControlAcquired" };
      return { ok: false, code: "NOT_HOLDER" };
    case "RELEASE":
      if (!mine) return { ok: false, code: "NOT_HOLDER" };
      return { ok: true, next: bump(null, null, null), event: "OperatorControlReleased" };
    case "TRANSFER":
      if (!mine) return { ok: false, code: "NOT_HOLDER" };
      if (!target || !target.canOperate || target.userId === actor.userId) return { ok: false, code: "INVALID_TARGET" };
      return { ok: true, next: bump(target.userId, null, expires), event: "OperatorControlTransferred" };
    case "TAKEOVER":
      if (!actor.canSupervise) return { ok: false, code: "FORBIDDEN" };
      return { ok: true, next: bump(actor.userId, actor.clientId, expires), event: free ? "OperatorControlAcquired" : "OperatorControlTakenOver" };
  }
}

/* ------------------------------------------------------------------ */
/* Execution queue                                                     */
/* ------------------------------------------------------------------ */

export interface QueueItem {
  lotId: string;
  lotNumber: string;
  position: number;
  state: LiveQueueState;
  lotStatus: LotState;
}

export function sortQueue<T extends { position: number }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => a.position - b.position);
}

/** The next lot the auctioneer should open: the first PENDING entry whose lot can still open. */
export function nextPending(items: readonly QueueItem[]): QueueItem | null {
  return sortQueue(items).find((i) => i.state === "PENDING" && (i.lotStatus === "QUEUED" || i.lotStatus === "PRE_BIDDING")) ?? null;
}

/**
 * Whether a lot may be opened now: it is the next PENDING lot, or a previously SKIPPED lot the
 * auctioneer returns to. Jumping ahead requires an explicit MOVE (audited), so a lot is never
 * skipped by accident.
 */
export function canOpenFromQueue(items: readonly QueueItem[], lotId: string): "OK" | "NOT_IN_QUEUE" | "NOT_NEXT_IN_QUEUE" | "LOT_NOT_OPENABLE" {
  const item = items.find((i) => i.lotId === lotId);
  if (!item) return "NOT_IN_QUEUE";
  if (item.lotStatus !== "QUEUED" && item.lotStatus !== "PRE_BIDDING") return "LOT_NOT_OPENABLE";
  if (item.state === "SKIPPED") return "OK";
  if (item.state !== "PENDING") return "LOT_NOT_OPENABLE";
  return nextPending(items)?.lotId === lotId ? "OK" : "NOT_NEXT_IN_QUEUE";
}

export type QueueChange = { ok: true; items: QueueItem[] } | { ok: false; code: "NOT_IN_QUEUE" | "NOT_MOVABLE" | "INVALID_POSITION" | "INVALID_STATE" };

/** MOVE / SKIP / RESTORE. Positions are re-packed 0..n-1; catalogue lot numbers never change. */
export function changeQueue(items: readonly QueueItem[], action: "MOVE" | "SKIP" | "RESTORE", lotId: string, toPosition1?: number): QueueChange {
  const ordered = sortQueue(items).map((i) => ({ ...i }));
  const idx = ordered.findIndex((i) => i.lotId === lotId);
  if (idx < 0) return { ok: false, code: "NOT_IN_QUEUE" };
  const item = ordered[idx]!;
  const movable = item.state === "PENDING" || item.state === "SKIPPED";
  if (action === "SKIP") {
    if (item.state !== "PENDING") return { ok: false, code: "INVALID_STATE" };
    item.state = "SKIPPED";
    return { ok: true, items: ordered };
  }
  if (action === "RESTORE") {
    if (item.state !== "SKIPPED") return { ok: false, code: "INVALID_STATE" };
    item.state = "PENDING";
    return { ok: true, items: ordered };
  }
  if (!movable) return { ok: false, code: "NOT_MOVABLE" };
  if (toPosition1 === undefined || !Number.isInteger(toPosition1) || toPosition1 < 1 || toPosition1 > ordered.length) return { ok: false, code: "INVALID_POSITION" };
  // A pending lot may not move in front of lots already offered (ACTIVE / DONE stay where they ran).
  const firstMovable = ordered.findIndex((i) => i.state === "PENDING" || i.state === "SKIPPED");
  if (toPosition1 - 1 < firstMovable) return { ok: false, code: "INVALID_POSITION" };
  ordered.splice(idx, 1);
  ordered.splice(toPosition1 - 1, 0, item);
  ordered.forEach((i, n) => (i.position = n));
  return { ok: true, items: ordered };
}

export interface ProgressCounts {
  total: number;
  completed: number;
  sold: number;
  unsold: number;
  withdrawn: number;
  remaining: number;
}

export function progressOf(items: readonly { lotStatus: LotState }[]): ProgressCounts {
  const sold = items.filter((i) => i.lotStatus === "SOLD").length;
  const unsold = items.filter((i) => i.lotStatus === "UNSOLD").length;
  const withdrawn = items.filter((i) => i.lotStatus === "WITHDRAWN" || i.lotStatus === "CANCELLED").length;
  const completed = sold + unsold + withdrawn;
  return { total: items.length, completed, sold, unsold, withdrawn, remaining: items.length - completed };
}

/* ------------------------------------------------------------------ */
/* Broadcast status                                                    */
/* ------------------------------------------------------------------ */

export type BroadcastStatusValue = "OFFLINE" | "CONNECTING" | "LIVE" | "RECONNECTING" | "BROADCAST_PAUSED" | "BROADCAST_ENDED";

/**
 * Broadcast status from what the media provider actually reports. LIVE requires a connected
 * publisher with a published track: a client claim is never enough.
 */
export function broadcastFromProvider(current: BroadcastStatusValue, provider: { publisherConnected: boolean; publishedTracks: number }): BroadcastStatusValue {
  if (current === "BROADCAST_ENDED" || current === "BROADCAST_PAUSED") return current;
  if (provider.publisherConnected && provider.publishedTracks > 0) return "LIVE";
  if (current === "LIVE" || current === "RECONNECTING") return "RECONNECTING";
  if (current === "CONNECTING") return "CONNECTING";
  return "OFFLINE";
}

/** Client (publisher) reports may only move a broadcast into non-LIVE states. */
export function broadcastFromClient(current: BroadcastStatusValue, reported: "CONNECTING" | "RECONNECTING" | "BROADCAST_PAUSED"): BroadcastStatusValue | null {
  if (current === "BROADCAST_ENDED") return null;
  if (reported === "BROADCAST_PAUSED") return "BROADCAST_PAUSED";
  if (reported === "RECONNECTING") return current === "LIVE" || current === "RECONNECTING" ? "RECONNECTING" : current === "BROADCAST_PAUSED" ? "CONNECTING" : "CONNECTING";
  return current === "LIVE" ? current : "CONNECTING";
}
