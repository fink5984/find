import { describe, expect, it } from "vitest";
import type { LotBiddingSnapshotDto, PublicAuctionEventDto } from "@find/contracts";
import { applyLotEvent, applyLotEvents, newCommandKey, newerSnapshot } from "./bidding-sync";

const ils = (amountMinor: string) => ({ amountMinor, currency: "ILS" });

const base: LotBiddingSnapshotDto = {
  lotNumber: "7",
  engineEnabled: true,
  closingStage: 0,
  status: "OPEN",
  currency: "ILS",
  openingBid: ils("10000"),
  currentPrice: ils("10000"),
  nextMinimumBid: ils("12500"),
  bidCount: 1,
  reserveStatus: null,
  acceptingBids: true,
  acceptingAdvanceBids: false,
  outcome: null,
  hammerPrice: null,
  sequence: 3,
  stateVersion: 2,
  updatedAt: "2026-12-01T10:00:00.000Z",
};

const event = (sequence: number, price: string, extra: Partial<PublicAuctionEventDto> = {}): PublicAuctionEventDto => ({
  eventId: `lot:7:${sequence}`,
  type: "BidAccepted",
  houseSlug: "h",
  auctionSlug: "a",
  lotNumber: "7",
  sequence,
  stateVersion: sequence,
  occurredAt: "2026-12-01T10:00:01.000Z",
  payload: { lot: { status: "OPEN", currentPrice: ils(price), nextMinimumBid: ils(String(Number(price) + 2500)), bidCount: sequence - 2, reserveStatus: null, outcome: null, hammerPrice: null } },
  ...extra,
});

describe("lot bidding synchronisation", () => {
  it("applies the next event in sequence", () => {
    const r = applyLotEvent(base, event(4, "12500"));
    expect(r.kind).toBe("applied");
    if (r.kind === "applied") expect(r.snapshot).toMatchObject({ sequence: 4, currentPrice: ils("12500"), nextMinimumBid: ils("15000"), acceptingBids: true });
  });

  it("drops duplicates and events of other lots", () => {
    expect(applyLotEvent(base, event(3, "10000")).kind).toBe("duplicate");
    expect(applyLotEvent(base, event(2, "9000")).kind).toBe("duplicate");
    expect(applyLotEvent(base, event(4, "12500", { lotNumber: "8" })).kind).toBe("duplicate");
  });

  it("detects a gap instead of applying out-of-order events", () => {
    expect(applyLotEvent(base, event(6, "17500"))).toEqual({ kind: "gap", after: 3 });
  });

  it("applies a recovered page in order and stops at a remaining gap", () => {
    const ok = applyLotEvents(base, [event(5, "15000"), event(4, "12500"), event(4, "12500")]);
    expect(ok.gap).toBe(false);
    expect(ok.snapshot).toMatchObject({ sequence: 5, currentPrice: ils("15000") });
    const gap = applyLotEvents(base, [event(4, "12500"), event(6, "17500")]);
    expect(gap.gap).toBe(true);
    expect(gap.snapshot.sequence).toBe(4);
  });

  it("closing events end bidding in the view", () => {
    const r = applyLotEvent(base, { ...event(4, "10000"), type: "LotSold", payload: { lot: { status: "SOLD", currentPrice: ils("10000"), nextMinimumBid: null, bidCount: 1, reserveStatus: null, outcome: "SOLD", hammerPrice: ils("10000") } } });
    if (r.kind !== "applied") throw new Error("expected applied");
    expect(r.snapshot).toMatchObject({ status: "SOLD", acceptingBids: false, hammerPrice: ils("10000") });
  });

  it("never lets an older snapshot replace a newer one", () => {
    const newer = { ...base, stateVersion: 5, sequence: 9, currentPrice: ils("20000") };
    expect(newerSnapshot(newer, base)).toBe(newer);
    expect(newerSnapshot(base, newer)).toBe(newer);
    expect(newerSnapshot(base, { ...base, sequence: 4 }).sequence).toBe(4);
  });

  it("creates distinct idempotency keys that satisfy the API pattern", () => {
    const a = newCommandKey();
    expect(a).toMatch(/^[A-Za-z0-9._:-]{8,100}$/);
    expect(newCommandKey()).not.toBe(a);
  });
});
