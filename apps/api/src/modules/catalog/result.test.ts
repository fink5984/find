import { describe, expect, it } from "vitest";
import { cleanCriteria } from "../account/account.service.js";
import { auctionPhase, lotResult } from "./catalog.mapper.js";

const op = (runState = "OPEN") => ({ currency: "ILS", runState, isExternalHistorical: false });
const hist = { currency: "USD", runState: "CLOSED", isExternalHistorical: true };
const base = { resultStatus: null, soldPriceMinor: null, soldPriceBasis: null, biddingState: null };

describe("auctionPhase (Phase 04.6)", () => {
  it("follows the engine state, never the date", () => {
    expect(auctionPhase({ runState: "UPCOMING", isExternalHistorical: false })).toBe("UPCOMING");
    expect(auctionPhase({ runState: "PRE_BIDDING", isExternalHistorical: false })).toBe("PRE_BIDDING");
    expect(auctionPhase({ runState: "OPEN", isExternalHistorical: false })).toBe("LIVE");
    expect(auctionPhase({ runState: "PAUSED", isExternalHistorical: false })).toBe("PAUSED");
    expect(auctionPhase({ runState: "CLOSED", isExternalHistorical: false })).toBe("ENDED");
    expect(auctionPhase({ runState: "CANCELLED", isExternalHistorical: false })).toBe("CANCELLED");
    expect(auctionPhase({ runState: "CLOSED", isExternalHistorical: true })).toBe("HISTORICAL");
  });
});

describe("lotResult (Phase 04.6)", () => {
  it("historical: published price with its basis; sold without price; unsold; withdrawn; unknown", () => {
    expect(lotResult({ ...base, status: "SOLD", resultStatus: "SOLD", soldPriceMinor: 160000n, soldPriceBasis: "HAMMER_PLUS_PREMIUM", auction: hist })).toEqual({ state: "SOLD", price: { amountMinor: "160000", currency: "USD" }, priceBasis: "HAMMER_PLUS_PREMIUM" });
    expect(lotResult({ ...base, status: "SOLD", resultStatus: "SOLD", soldPriceMinor: 5n, auction: hist })?.priceBasis).toBe("UNSPECIFIED");
    expect(lotResult({ ...base, status: "SOLD", resultStatus: "SOLD", auction: hist })).toEqual({ state: "SOLD", price: null, priceBasis: null });
    expect(lotResult({ ...base, status: "UNSOLD", resultStatus: "UNSOLD", auction: hist })?.state).toBe("UNSOLD");
    expect(lotResult({ ...base, status: "WITHDRAWN", resultStatus: "CANCELLED", auction: hist })?.state).toBe("WITHDRAWN");
    expect(lotResult({ ...base, status: "QUEUED", resultStatus: "RESULT_UNKNOWN", auction: hist })?.state).toBe("UNKNOWN");
  });

  it("a missing price never turns into 'unsold'", () => {
    expect(lotResult({ ...base, status: "QUEUED", resultStatus: null, auction: hist })?.state).toBe("UNKNOWN");
  });

  it("FIND sales: hammer from the engine; no result while bidding; unknown once the sale ended", () => {
    expect(lotResult({ ...base, status: "SOLD", auction: op("CLOSED"), biddingState: { currentPriceMinor: 25000n, outcome: "SOLD" } })).toEqual({ state: "SOLD", price: { amountMinor: "25000", currency: "ILS" }, priceBasis: "HAMMER" });
    expect(lotResult({ ...base, status: "UNSOLD", auction: op("CLOSED"), biddingState: { currentPriceMinor: 9000n, outcome: "RESERVE_NOT_MET" } })).toEqual({ state: "UNSOLD", price: null, priceBasis: null });
    expect(lotResult({ ...base, status: "OPEN", auction: op("OPEN"), biddingState: { currentPriceMinor: 9000n, outcome: null } })).toBeNull();
    expect(lotResult({ ...base, status: "QUEUED", auction: op("CLOSED") })?.state).toBe("UNKNOWN");
  });
});

describe("saved search criteria (stored as data, never executed)", () => {
  it("keeps only known, well-formed keys and rejects empty criteria", () => {
    expect(cleanCriteria({ q: "  Torah  ", category: "judaica", minPrice: "100", currency: "ILS" })).toEqual({ q: "Torah", category: "judaica", minPrice: "100", currency: "ILS" });
    expect(cleanCriteria({ q: "x", category: "Bad Slug!", minPrice: "1e9", house: "a'; DROP" } as never)).toEqual({ q: "x" });
    expect(() => cleanCriteria({})).toThrow();
  });
});
