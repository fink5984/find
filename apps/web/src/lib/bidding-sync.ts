/**
 * Client-side synchronisation of a lot's public bidding state with the authoritative server.
 * Pure functions (unit-tested): the realtime stream is only a notification transport, so the
 * client applies events strictly in sequence, drops duplicates, detects gaps (then recovers from
 * the REST events endpoint or a fresh snapshot) and never lets an older state replace a newer one.
 * Winners are never decided here — the displayed state always comes from the server.
 */
import type { LotBiddingSnapshotDto, MoneyDto, PublicAuctionEventDto } from "@find/contracts";

/** Public lot view carried by every public lot event (server-side LotEngine.publicView()). */
interface EventLotView {
  status: LotBiddingSnapshotDto["status"];
  currentPrice: MoneyDto | null;
  nextMinimumBid: MoneyDto | null;
  bidCount: number;
  reserveStatus: LotBiddingSnapshotDto["reserveStatus"];
  outcome: LotBiddingSnapshotDto["outcome"];
  hammerPrice: MoneyDto | null;
  /** Package 04 live closing call (absent in events written before package 04). */
  closingStage?: number;
}

export type ApplyResult = { kind: "applied"; snapshot: LotBiddingSnapshotDto } | { kind: "duplicate" } | { kind: "gap"; after: number };

export function applyLotEvent(current: LotBiddingSnapshotDto, event: PublicAuctionEventDto): ApplyResult {
  if (event.lotNumber !== current.lotNumber) return { kind: "duplicate" };
  if (event.sequence <= current.sequence) return { kind: "duplicate" };
  if (event.sequence > current.sequence + 1) return { kind: "gap", after: current.sequence };
  const view = (event.payload as { lot?: EventLotView }).lot;
  if (!view) return { kind: "applied", snapshot: { ...current, sequence: event.sequence, stateVersion: Math.max(current.stateVersion, event.stateVersion) } };
  const live = view.status === "OPEN" || view.status === "CLOSING";
  return {
    kind: "applied",
    snapshot: {
      ...current,
      status: view.status,
      currentPrice: view.currentPrice,
      nextMinimumBid: view.nextMinimumBid,
      bidCount: view.bidCount,
      reserveStatus: view.reserveStatus,
      outcome: view.outcome,
      hammerPrice: view.hammerPrice,
      closingStage: view.status === "CLOSING" ? (view.closingStage ?? 1) : 0,
      acceptingBids: live && view.nextMinimumBid !== null,
      acceptingAdvanceBids: view.status === "PRE_BIDDING" && view.nextMinimumBid !== null,
      sequence: event.sequence,
      stateVersion: Math.max(current.stateVersion, event.stateVersion),
      updatedAt: event.occurredAt,
    },
  };
}

/** Applies a page of events in order; stops at the first gap (the caller then refetches). */
export function applyLotEvents(current: LotBiddingSnapshotDto, events: PublicAuctionEventDto[]): { snapshot: LotBiddingSnapshotDto; gap: boolean } {
  let snapshot = current;
  for (const e of [...events].sort((a, b) => a.sequence - b.sequence)) {
    const r = applyLotEvent(snapshot, e);
    if (r.kind === "gap") return { snapshot, gap: true };
    if (r.kind === "applied") snapshot = r.snapshot;
  }
  return { snapshot, gap: false };
}

/**
 * Chooses between the state the client holds and one it just received (snapshot or command
 * response). The newer authoritative state wins; equal versions prefer the higher sequence.
 */
export function newerSnapshot(current: LotBiddingSnapshotDto, incoming: LotBiddingSnapshotDto): LotBiddingSnapshotDto {
  if (incoming.stateVersion > current.stateVersion) return incoming;
  if (incoming.stateVersion === current.stateVersion && incoming.sequence >= current.sequence) return incoming;
  return current;
}

/** Idempotency key for one user action (reused for every retry of that action). */
export function newCommandKey(): string {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `web-${random}`;
}
