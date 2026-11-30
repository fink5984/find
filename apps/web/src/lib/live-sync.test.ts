import { describe, expect, it } from "vitest";
import type { LiveRoomDto, PublicAuctionEventDto } from "@find/contracts";
import { parseSseBlock } from "./event-stream";
import { applyEngineEvent, classifyLiveEvent, closingCall, liveClientId, newerRoom } from "./live-sync";

const money = (v: string) => ({ amountMinor: v, currency: "ILS" });
function room(seq = 5): LiveRoomDto {
  return {
    house: { slug: "h", name: "H", logoUrl: null },
    auction: { slug: "a", title: "A", currency: "ILS", timezone: "Asia/Jerusalem" },
    status: "LIVE",
    sequence: seq,
    stateVersion: seq,
    currentLot: {
      lotNumber: "7",
      title: "Lot",
      description: null,
      conditionReport: null,
      images: [],
      estimateLow: null,
      estimateHigh: null,
      startingPrice: money("10000"),
      bidding: { lotNumber: "7", engineEnabled: true, status: "OPEN", currency: "ILS", openingBid: money("10000"), currentPrice: money("10000"), nextMinimumBid: money("12500"), bidCount: 1, reserveStatus: null, acceptingBids: true, acceptingAdvanceBids: false, outcome: null, hammerPrice: null, closingStage: 0, sequence: 3, stateVersion: 3, updatedAt: "2027-01-01T10:00:00Z" },
      recentBids: [],
    },
    progress: { total: 3, completed: 0, sold: 0, unsold: 0, withdrawn: 0, remaining: 3, currentPosition: 1 },
    upcoming: [],
    recent: [],
    broadcast: { status: "LIVE", available: true, mode: "BROWSER", since: null },
    publicBidSources: true,
    serverTime: "2027-01-01T10:00:00Z",
  };
}
const ev = (over: Partial<PublicAuctionEventDto>): PublicAuctionEventDto => ({ eventId: "e", type: "BidAccepted", houseSlug: "h", auctionSlug: "a", lotNumber: "7", sequence: 4, stateVersion: 4, occurredAt: "2027-01-01T10:00:01Z", payload: {}, ...over });

describe("live room synchronisation", () => {
  it("applies the next bid of the current lot in order and records it once", () => {
    const e = ev({ payload: { amount: money("12500"), source: "FLOOR", bidType: "DIRECT", lot: { status: "OPEN", currentPrice: money("12500"), nextMinimumBid: money("15000"), bidCount: 2, reserveStatus: null, outcome: null, hammerPrice: null, closingStage: 0 } } });
    const r = applyEngineEvent(room(), e);
    expect(r.kind).toBe("apply");
    const next = (r as { room: LiveRoomDto }).room;
    expect(next.currentLot!.bidding.currentPrice).toEqual(money("12500"));
    expect(next.currentLot!.recentBids.map((b) => [b.sequence, b.source])).toEqual([[4, "FLOOR"]]);
    expect(applyEngineEvent(next, e)).toEqual({ kind: "ignore" }); // duplicate delivery
  });

  it("hides bid sources when the house does not publish them", () => {
    const r = applyEngineEvent({ ...room(), publicBidSources: false }, ev({ payload: { amount: money("12500"), source: "TELEPHONE", lot: { status: "OPEN", currentPrice: money("12500"), nextMinimumBid: money("15000"), bidCount: 2, reserveStatus: null, outcome: null, hammerPrice: null } } }));
    expect((r as { room: LiveRoomDto }).room.currentLot!.recentBids[0]!.source).toBeNull();
  });

  it("reloads on a sequence gap, another lot's event or an auction-level event", () => {
    expect(applyEngineEvent(room(), ev({ sequence: 6 }))).toEqual({ kind: "reload" });
    expect(applyEngineEvent(room(), ev({ lotNumber: "8" }))).toEqual({ kind: "reload" });
    expect(applyEngineEvent(room(), ev({ lotNumber: null, type: "AuctionPaused" }))).toEqual({ kind: "reload" });
  });

  it("carries the closing call; a lower-sequence snapshot never replaces a newer one", () => {
    const r = applyEngineEvent(room(), ev({ type: "LotClosingAdvanced", payload: { stage: 2, lot: { status: "CLOSING", currentPrice: money("10000"), nextMinimumBid: money("12500"), bidCount: 1, reserveStatus: null, outcome: null, hammerPrice: null, closingStage: 2 } } }));
    const next = (r as { room: LiveRoomDto }).room;
    expect(closingCall(next.currentLot!.bidding.status, next.currentLot!.bidding.closingStage)).toBe("goingTwice");
    expect(newerRoom(room(9), room(8)).sequence).toBe(9);
    expect(newerRoom(room(8), room(9)).sequence).toBe(9);
    const stale = room(9);
    stale.currentLot!.bidding.stateVersion = 1;
    expect(newerRoom(room(9), stale).currentLot!.bidding.stateVersion).toBe(3);
  });

  it("session events: duplicates ignored, everything else reloads", () => {
    expect(classifyLiveEvent(5, 5)).toBe("duplicate");
    expect(classifyLiveEvent(5, 6)).toBe("reload");
    expect(classifyLiveEvent(5, 9)).toBe("reload");
  });

  it("parses SSE blocks and keeps a stable per-tab operator client id", () => {
    expect(parseSseBlock('event: live-event\ndata: {"sequence":3}')).toEqual({ type: "live-event", data: { sequence: 3 } });
    expect(parseSseBlock(": comment")).toBeNull();
    const store = new Map<string, string>();
    const s = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const id = liveClientId(s);
    expect(id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(liveClientId(s)).toBe(id);
  });
});
