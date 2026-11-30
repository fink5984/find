/**
 * AuctionStateService / LotStateService — explicit execution state machines.
 * Publication state (DRAFT/SCHEDULED/PUBLISHED/…) is separate and owned by the manage module.
 * See docs/AUCTION_STATE_MACHINE.md.
 */
import type { AuctionEngineCommand, LotEngineCommand, Permission } from "@find/contracts";
import { reject } from "./rejection.js";

export type AuctionRunState = "UPCOMING" | "PRE_BIDDING" | "OPEN" | "PAUSED" | "CLOSED" | "CANCELLED";
export type LotState = "QUEUED" | "PRE_BIDDING" | "OPEN" | "PAUSED" | "CLOSING" | "SOLD" | "UNSOLD" | "WITHDRAWN" | "CANCELLED";

export const FINAL_LOT_STATES: readonly LotState[] = ["SOLD", "UNSOLD", "WITHDRAWN", "CANCELLED"];
export const LIVE_LOT_STATES: readonly LotState[] = ["OPEN", "PAUSED", "CLOSING"];

/** Auction transitions: command → allowed source states → target state. */
export const AUCTION_TRANSITIONS: Record<AuctionEngineCommand, { from: readonly AuctionRunState[]; to: AuctionRunState }> = {
  ENABLE_PRE_BIDDING: { from: ["UPCOMING"], to: "PRE_BIDDING" },
  START: { from: ["UPCOMING", "PRE_BIDDING"], to: "OPEN" },
  PAUSE: { from: ["OPEN"], to: "PAUSED" },
  RESUME: { from: ["PAUSED"], to: "OPEN" },
  COMPLETE: { from: ["OPEN", "PAUSED"], to: "CLOSED" },
  CANCEL: { from: ["UPCOMING", "PRE_BIDDING", "OPEN", "PAUSED"], to: "CANCELLED" },
};

/**
 * Lot transitions. Target "OUTCOME" means the close decision (SOLD / UNSOLD) is computed from the
 * authoritative state (leader, reserve) inside the transaction.
 */
export const LOT_TRANSITIONS: Record<LotEngineCommand, { from: readonly LotState[]; to: LotState | "OUTCOME" }> = {
  OPEN: { from: ["QUEUED", "PRE_BIDDING"], to: "OPEN" },
  PAUSE: { from: ["OPEN", "CLOSING"], to: "PAUSED" },
  RESUME: { from: ["PAUSED", "CLOSING"], to: "OPEN" },
  BEGIN_CLOSING: { from: ["OPEN"], to: "CLOSING" },
  GOING_TWICE: { from: ["CLOSING"], to: "CLOSING" },
  CLOSE: { from: ["OPEN", "PAUSED", "CLOSING"], to: "OUTCOME" },
  PASS: { from: ["OPEN", "PAUSED", "CLOSING"], to: "UNSOLD" },
  WITHDRAW: { from: ["QUEUED", "PRE_BIDDING", "OPEN", "PAUSED", "CLOSING"], to: "WITHDRAWN" },
  CANCEL: { from: ["QUEUED", "PRE_BIDDING", "OPEN", "PAUSED", "CLOSING"], to: "CANCELLED" },
  REOPEN: { from: ["UNSOLD"], to: "OPEN" },
};

/** Auction run states in which each lot command may be issued. */
const LOT_COMMAND_AUCTION_STATES: Record<LotEngineCommand, readonly AuctionRunState[]> = {
  OPEN: ["OPEN"],
  PAUSE: ["OPEN", "PAUSED"],
  RESUME: ["OPEN"],
  BEGIN_CLOSING: ["OPEN"],
  GOING_TWICE: ["OPEN"],
  CLOSE: ["OPEN", "PAUSED"],
  PASS: ["OPEN", "PAUSED"],
  WITHDRAW: ["UPCOMING", "PRE_BIDDING", "OPEN", "PAUSED"],
  CANCEL: ["UPCOMING", "PRE_BIDDING", "OPEN", "PAUSED"],
  REOPEN: ["OPEN"],
};

/** Permission required for every command (enforced server-side before the transaction). */
export const AUCTION_COMMAND_PERMISSION: Record<AuctionEngineCommand, Permission> = {
  ENABLE_PRE_BIDDING: "auction.operate",
  START: "auction.operate",
  PAUSE: "auction.operate",
  RESUME: "auction.operate",
  COMPLETE: "auction.operate",
  CANCEL: "auction.correct",
};

export const LOT_COMMAND_PERMISSION: Record<LotEngineCommand, Permission> = {
  OPEN: "auction.operate",
  PAUSE: "auction.operate",
  RESUME: "auction.operate",
  BEGIN_CLOSING: "auction.operate",
  GOING_TWICE: "auction.operate",
  CLOSE: "auction.operate",
  PASS: "auction.operate",
  WITHDRAW: "auction.operate",
  CANCEL: "auction.correct",
  REOPEN: "auction.correct",
};

export function assertAuctionTransition(command: AuctionEngineCommand, from: AuctionRunState): AuctionRunState {
  const rule = AUCTION_TRANSITIONS[command];
  if (!rule.from.includes(from)) reject("INVALID_STATE_TRANSITION", `AUCTION_${from}_${command}`);
  return rule.to;
}

export function assertLotTransition(command: LotEngineCommand, lot: LotState, auction: AuctionRunState): LotState | "OUTCOME" {
  const rule = LOT_TRANSITIONS[command];
  if (!rule.from.includes(lot)) reject("INVALID_STATE_TRANSITION", `LOT_${lot}_${command}`);
  if (!LOT_COMMAND_AUCTION_STATES[command].includes(auction)) reject("INVALID_STATE_TRANSITION", `AUCTION_${auction}_LOT_${command}`);
  return rule.to;
}

export type BidPhase = "ADVANCE" | "LIVE";

/**
 * Whether a bid command may be accepted in the given states, and in which phase. Order of checks
 * gives the most useful code: closed lot > auction state > lot state.
 */
export function biddingPhase(auction: AuctionRunState, lot: LotState): BidPhase {
  if (FINAL_LOT_STATES.includes(lot)) reject("LOT_CLOSED", `LOT_${lot}`);
  if (auction === "PAUSED") reject("AUCTION_PAUSED", "AUCTION_PAUSED");
  if (auction !== "PRE_BIDDING" && auction !== "OPEN") reject("AUCTION_NOT_OPEN", `AUCTION_${auction}`);
  if (lot === "PRE_BIDDING") return "ADVANCE";
  if (lot === "OPEN" || lot === "CLOSING") {
    if (auction !== "OPEN") reject("AUCTION_NOT_OPEN", `AUCTION_${auction}`);
    return "LIVE";
  }
  reject("LOT_NOT_OPEN", `LOT_${lot}`);
}
