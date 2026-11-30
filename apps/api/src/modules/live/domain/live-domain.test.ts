import { describe, expect, it } from "vitest";
import { broadcastFromClient, broadcastFromProvider, canOpenFromQueue, changeQueue, COMMAND_MAP, decideLease, deriveStatus, holdsLease, type Lease, LIVE_COMMAND_PERMISSION, nextPending, progressOf, type QueueItem } from "./live-domain.js";

const T0 = new Date("2027-03-01T10:00:00Z");
const later = (s: number) => new Date(T0.getTime() + s * 1000);
const free: Lease = { holderUserId: null, holderClientId: null, expiresAt: null, version: 0 };
const op = (userId: string, clientId = "client-aaaa", extra: Partial<{ canOperate: boolean; canSupervise: boolean }> = {}) => ({ userId, clientId, canOperate: true, canSupervise: false, ...extra });

describe("session status (derived from the engine run state)", () => {
  it("uses preparation state only before the engine runs", () => {
    expect(deriveStatus("PREPARING", "UPCOMING")).toBe("PREPARING");
    expect(deriveStatus("READY", "PRE_BIDDING")).toBe("READY");
    expect(deriveStatus("PREPARING", "OPEN")).toBe("LIVE");
    expect(deriveStatus("READY", "PAUSED")).toBe("PAUSED");
    expect(deriveStatus("READY", "CLOSED")).toBe("COMPLETED");
    expect(deriveStatus(null, "CANCELLED")).toBe("CANCELLED");
  });

  it("maps every live command to exactly one engine command; REOPEN needs auction.correct", () => {
    expect(COMMAND_MAP.GOING_ONCE).toEqual({ kind: "lot", engine: "BEGIN_CLOSING" });
    expect(COMMAND_MAP.SELL).toEqual({ kind: "lot", engine: "CLOSE" });
    expect(COMMAND_MAP.END).toEqual({ kind: "auction", engine: "COMPLETE" });
    expect(LIVE_COMMAND_PERMISSION.REOPEN).toBe("auction.correct");
    expect(LIVE_COMMAND_PERMISSION.SELL).toBe("auction.operate");
  });
});

describe("operator control lease", () => {
  it("acquire → renew → release by the holder's own client only", () => {
    const a = decideLease("ACQUIRE", free, op("u1"), T0, 30);
    expect(a.ok && a.event).toBe("OperatorControlAcquired");
    const lease = (a as { next: Lease }).next;
    expect(holdsLease(lease, "u1", "client-aaaa", later(10))).toBe(true);
    expect(holdsLease(lease, "u1", "client-bbbb", later(10))).toBe(false);
    expect(decideLease("RENEW", lease, op("u1", "client-bbbb"), later(10), 30)).toEqual({ ok: false, code: "NOT_HOLDER" });
    const r = decideLease("RENEW", lease, op("u1"), later(10), 30);
    expect(r.ok && (r as { next: Lease }).next.expiresAt!.getTime()).toBe(later(40).getTime());
    expect(decideLease("RELEASE", lease, op("u2"), later(10), 30)).toEqual({ ok: false, code: "NOT_HOLDER" });
    const rel = decideLease("RELEASE", lease, op("u1"), later(10), 30);
    expect(rel.ok && (rel as { next: Lease }).next.holderUserId).toBeNull();
  });

  it("a second operator cannot take a live lease; an abandoned (expired) lease can be acquired", () => {
    const lease = (decideLease("ACQUIRE", free, op("u1"), T0, 30) as { next: Lease }).next;
    expect(decideLease("ACQUIRE", lease, op("u2", "client-cccc"), later(5), 30)).toEqual({ ok: false, code: "LEASE_HELD" });
    expect(holdsLease(lease, "u1", "client-aaaa", later(31))).toBe(false);
    const taken = decideLease("ACQUIRE", lease, op("u2", "client-cccc"), later(31), 30);
    expect(taken.ok && (taken as { next: Lease }).next.holderUserId).toBe("u2");
  });

  it("transfer binds to the target user until its first renewal; only to an operator", () => {
    const lease = (decideLease("ACQUIRE", free, op("u1"), T0, 30) as { next: Lease }).next;
    expect(decideLease("TRANSFER", lease, op("u1"), later(1), 30, { userId: "u3", canOperate: false })).toEqual({ ok: false, code: "INVALID_TARGET" });
    const t = decideLease("TRANSFER", lease, op("u1"), later(1), 30, { userId: "u2", canOperate: true });
    expect(t.ok && t.event).toBe("OperatorControlTransferred");
    const next = (t as { next: Lease }).next;
    expect(holdsLease(next, "u2", "any-client-1", later(2))).toBe(true);
    expect(holdsLease(next, "u1", "client-aaaa", later(2))).toBe(false);
    const bound = (decideLease("RENEW", next, op("u2", "client-dddd"), later(3), 30) as { next: Lease }).next;
    expect(bound.holderClientId).toBe("client-dddd");
  });

  it("takeover requires the supervisor permission and is audited as such", () => {
    const lease = (decideLease("ACQUIRE", free, op("u1"), T0, 30) as { next: Lease }).next;
    expect(decideLease("TAKEOVER", lease, op("u2"), later(1), 30)).toEqual({ ok: false, code: "FORBIDDEN" });
    const t = decideLease("TAKEOVER", lease, op("u9", "client-ssss", { canSupervise: true }), later(1), 30);
    expect(t.ok && t.event).toBe("OperatorControlTakenOver");
    expect(decideLease("ACQUIRE", free, op("u1", "client-aaaa", { canOperate: false }), T0, 30)).toEqual({ ok: false, code: "FORBIDDEN" });
  });
});

describe("execution queue", () => {
  const q = (): QueueItem[] => [
    { lotId: "a", lotNumber: "1", position: 0, state: "DONE", lotStatus: "SOLD" },
    { lotId: "b", lotNumber: "2", position: 1, state: "PENDING", lotStatus: "QUEUED" },
    { lotId: "c", lotNumber: "3", position: 2, state: "PENDING", lotStatus: "QUEUED" },
    { lotId: "d", lotNumber: "3A", position: 3, state: "PENDING", lotStatus: "PRE_BIDDING" },
  ];

  it("only the next pending lot (or a skipped one) may open — no accidental skipping", () => {
    expect(nextPending(q())?.lotNumber).toBe("2");
    expect(canOpenFromQueue(q(), "b")).toBe("OK");
    expect(canOpenFromQueue(q(), "c")).toBe("NOT_NEXT_IN_QUEUE");
    expect(canOpenFromQueue(q(), "a")).toBe("LOT_NOT_OPENABLE");
    expect(canOpenFromQueue(q(), "zz")).toBe("NOT_IN_QUEUE");
    const skipped = changeQueue(q(), "SKIP", "b");
    expect(skipped.ok).toBe(true);
    const items = (skipped as { items: QueueItem[] }).items;
    expect(nextPending(items)?.lotNumber).toBe("3");
    expect(canOpenFromQueue(items, "b")).toBe("OK"); // returning to a skipped lot
  });

  it("moves re-pack positions but never renumber lots; finished lots cannot move or be passed", () => {
    const moved = changeQueue(q(), "MOVE", "d", 2);
    expect(moved.ok).toBe(true);
    const items = (moved as { items: QueueItem[] }).items;
    expect(items.map((i) => i.lotNumber)).toEqual(["1", "3A", "2", "3"]);
    expect(items.map((i) => i.position)).toEqual([0, 1, 2, 3]);
    expect(changeQueue(q(), "MOVE", "a", 3)).toEqual({ ok: false, code: "NOT_MOVABLE" });
    expect(changeQueue(q(), "MOVE", "c", 1)).toEqual({ ok: false, code: "INVALID_POSITION" });
    expect(changeQueue(q(), "MOVE", "c", 9)).toEqual({ ok: false, code: "INVALID_POSITION" });
    expect(changeQueue(q(), "RESTORE", "c")).toEqual({ ok: false, code: "INVALID_STATE" });
  });

  it("progress counts engine outcomes", () => {
    expect(progressOf([{ lotStatus: "SOLD" }, { lotStatus: "UNSOLD" }, { lotStatus: "WITHDRAWN" }, { lotStatus: "QUEUED" }])).toEqual({ total: 4, completed: 3, sold: 1, unsold: 1, withdrawn: 1, remaining: 1 });
  });
});

describe("broadcast status", () => {
  it("LIVE only from the provider (publisher with a published track), never from a client report", () => {
    expect(broadcastFromProvider("CONNECTING", { publisherConnected: true, publishedTracks: 0 })).toBe("CONNECTING");
    expect(broadcastFromProvider("CONNECTING", { publisherConnected: true, publishedTracks: 2 })).toBe("LIVE");
    expect(broadcastFromProvider("LIVE", { publisherConnected: false, publishedTracks: 0 })).toBe("RECONNECTING");
    expect(broadcastFromProvider("OFFLINE", { publisherConnected: false, publishedTracks: 0 })).toBe("OFFLINE");
    expect(broadcastFromProvider("BROADCAST_PAUSED", { publisherConnected: true, publishedTracks: 2 })).toBe("BROADCAST_PAUSED");
    expect(broadcastFromClient("CONNECTING", "CONNECTING")).toBe("CONNECTING");
    expect(broadcastFromClient("LIVE", "RECONNECTING")).toBe("RECONNECTING");
    expect(broadcastFromClient("BROADCAST_ENDED", "CONNECTING")).toBeNull();
    for (const s of ["OFFLINE", "CONNECTING", "RECONNECTING", "BROADCAST_PAUSED"] as const) {
      for (const r of ["CONNECTING", "RECONNECTING", "BROADCAST_PAUSED"] as const) expect(broadcastFromClient(s, r)).not.toBe("LIVE");
    }
  });
});
