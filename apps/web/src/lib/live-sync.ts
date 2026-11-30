/**
 * Pure synchronisation rules of the live interfaces (unit-tested).
 *
 * Two independent ordered streams reach a live screen:
 *   - engine events ("auction-event"): per-lot public sequences, applied to the current lot with
 *     the Phase 03 rules (applyLotEvent); a gap or another lot's event → reload the snapshot;
 *   - session events ("live-event"): one contiguous sequence per session; a duplicate is dropped,
 *     anything else (including a gap) reloads the snapshot (they are rare: lot transitions, pause…).
 * The browser never decides a price, a leader or an outcome; it only displays server state.
 */
import type { LiveBidDto, LiveRoomDto, PublicAuctionEventDto } from "@find/contracts";
import { applyLotEvent } from "./bidding-sync";

export type RoomAction = { kind: "apply"; room: LiveRoomDto } | { kind: "ignore" } | { kind: "reload" };

const BID_EVENTS = new Set(["BidAccepted", "AutomaticBidAccepted"]);

/** Applies one public engine event to the room's current lot (fast path, no request). */
export function applyEngineEvent(room: LiveRoomDto, e: PublicAuctionEventDto): RoomAction {
  const cur = room.currentLot;
  if (!e.lotNumber) return { kind: "reload" }; // auction-level (start, pause, completion…)
  if (!cur || e.lotNumber !== cur.lotNumber) return { kind: "reload" }; // another lot changed (withdrawal, opening…)
  const r = applyLotEvent(cur.bidding, e);
  if (r.kind === "duplicate") return { kind: "ignore" };
  if (r.kind === "gap") return { kind: "reload" };
  let recentBids = cur.recentBids;
  if (BID_EVENTS.has(e.type)) {
    const p = e.payload as { amount?: LiveBidDto["amount"]; source?: LiveBidDto["source"]; bidType?: string };
    if (p.amount) {
      const bid: LiveBidDto = { sequence: e.sequence, amount: p.amount, source: room.publicBidSources ? (p.source ?? null) : null, automatic: p.bidType === "AUTOMATIC", occurredAt: e.occurredAt };
      recentBids = [bid, ...cur.recentBids.filter((b) => b.sequence !== e.sequence)].slice(0, 12);
    }
  }
  return { kind: "apply", room: { ...room, currentLot: { ...cur, bidding: r.snapshot, recentBids } } };
}

/** Session events: only duplicates are ignored; everything else reloads the authoritative snapshot. */
export function classifyLiveEvent(lastSequence: number, sequence: number): "duplicate" | "reload" {
  return sequence <= lastSequence ? "duplicate" : "reload";
}

/** A reloaded snapshot replaces the held one unless it is older (out-of-order responses). */
export function newerRoom(current: LiveRoomDto | null, incoming: LiveRoomDto): LiveRoomDto {
  if (!current) return incoming;
  if (incoming.sequence < current.sequence) return current;
  const a = current.currentLot;
  const b = incoming.currentLot;
  if (incoming.sequence === current.sequence && a && b && a.lotNumber === b.lotNumber && b.bidding.stateVersion < a.bidding.stateVersion) return current;
  return incoming;
}

/** Closing call label key for a lot state (null when no call is in progress). */
export function closingCall(status: string, stage: number): "goingOnce" | "goingTwice" | null {
  if (status !== "CLOSING") return null;
  return stage >= 2 ? "goingTwice" : "goingOnce";
}

/** Stable per-tab client id for the operator lease (one browser tab = one operator client). */
export function liveClientId(storage: Pick<Storage, "getItem" | "setItem"> | null): string {
  const existing = storage?.getItem("find:live-client");
  if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing;
  const id = `c${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
  storage?.setItem("find:live-client", id);
  return id;
}
