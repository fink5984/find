/**
 * Package 03 — auction engine contracts.
 *
 * Public DTOs (snapshots, public bid history, public events) never carry internal ids, bidder
 * identities, proxy maximums, reserve amounts, approval limits or staff notes. Bidder-private
 * DTOs (My*) are returned only to the authenticated owner. Manage* DTOs are staff-only and
 * carry confidential values only when the caller holds `bidding.confidential`.
 *
 * Money is always integer minor units as a base-10 string plus an ISO 4217 currency.
 */
import type { LotStatus, MoneyDto, PublicAuctionStatus } from "./index.js";
import type { RegistrationStatus } from "./manage.js";

/* ------------------------------------------------------------------ */
/* Error codes                                                         */
/* ------------------------------------------------------------------ */

export const BIDDING_ERROR_CODES = [
  "BID_TOO_LOW",
  "INVALID_AMOUNT",
  "INVALID_CURRENCY",
  "AUCTION_NOT_OPEN",
  "LOT_NOT_OPEN",
  "LOT_CLOSED",
  "AUCTION_PAUSED",
  "BIDDER_NOT_APPROVED",
  "BIDDER_SUSPENDED",
  "BIDDING_LIMIT_EXCEEDED",
  "DUPLICATE_COMMAND",
  "IDEMPOTENCY_CONFLICT",
  "STALE_STATE",
  "INVALID_STATE_TRANSITION",
  "HISTORICAL_AUCTION_NOT_BIDDABLE",
  "TEMPORARY_FAILURE",
  // Additional, more specific business codes.
  "ALREADY_LEADING",
  "BID_TYPE_NOT_ALLOWED",
  "PRE_BID_CUTOFF_PASSED",
  "INSTRUCTION_NOT_FOUND",
  "INSTRUCTION_CHANGE_NOT_ALLOWED",
  "RULES_LOCKED",
  "ENGINE_NOT_INITIALIZED",
  // Package 04: live studio (recorded durably like every engine rejection).
  "OPERATOR_CONTROL_REQUIRED",
  "LIVE_SESSION_NOT_ACTIVE",
] as const;
export type BiddingErrorCode = (typeof BIDDING_ERROR_CODES)[number];

/* ------------------------------------------------------------------ */
/* Enumerations                                                        */
/* ------------------------------------------------------------------ */

export const BID_TYPES = ["DIRECT", "AUTOMATIC"] as const;
export type BidType = (typeof BID_TYPES)[number];

/** FLOOR / TELEPHONE / INTEGRATION are prepared at domain level for package 04. */
export const BID_SOURCES = ["ONLINE", "ABSENTEE", "PROXY", "FLOOR", "TELEPHONE", "INTEGRATION"] as const;
export type BidSource = (typeof BID_SOURCES)[number];

export const LOT_OUTCOMES = ["SOLD", "UNSOLD", "RESERVE_NOT_MET", "WITHDRAWN", "CANCELLED"] as const;
export type LotOutcome = (typeof LOT_OUTCOMES)[number];

export const INSTRUCTION_STATUSES = ["ACTIVE", "EXHAUSTED", "CANCELLED", "WON", "LOST", "CLOSED"] as const;
export type InstructionStatus = (typeof INSTRUCTION_STATUSES)[number];

/** Public reserve indicator; null in snapshots when the auction hides reserve status. */
export type ReserveStatus = "NO_RESERVE" | "MET" | "NOT_MET";

export const AUCTION_ENGINE_COMMANDS = ["ENABLE_PRE_BIDDING", "START", "PAUSE", "RESUME", "COMPLETE", "CANCEL"] as const;
export type AuctionEngineCommand = (typeof AUCTION_ENGINE_COMMANDS)[number];

export const LOT_ENGINE_COMMANDS = ["OPEN", "PAUSE", "RESUME", "BEGIN_CLOSING", "GOING_TWICE", "CLOSE", "PASS", "WITHDRAW", "CANCEL", "REOPEN"] as const;
export type LotEngineCommand = (typeof LOT_ENGINE_COMMANDS)[number];

export const CORRECTION_TYPES = ["VOID_BID", "VOID_AWARD"] as const;
export type CorrectionType = (typeof CORRECTION_TYPES)[number];

/* ------------------------------------------------------------------ */
/* Rules                                                               */
/* ------------------------------------------------------------------ */

/** [fromMinor, toMinor): lower bound inclusive, upper bound exclusive; toMinor null = open-ended. */
export interface IncrementBandDto {
  fromMinor: string;
  toMinor: string | null;
  incrementMinor: string;
}

/** Rules everybody may read (no confidential inputs: no limits, no reserves). */
export interface PublicBiddingRulesDto {
  version: number;
  currency: string;
  increments: IncrementBandDto[];
  directBids: boolean;
  maxBids: boolean;
  absenteeBids: boolean;
  jumpBidsAllowed: boolean;
  offIncrementPolicy: "REJECT" | "ACCEPT";
  advanceResolution: "IMMEDIATE" | "AT_OPEN";
  preBidCutoffAt: string | null;
  approvalRequired: boolean;
  reserveVisibility: "HIDDEN" | "SHOW_MET";
  tiePolicy: "EARLIEST_SEQUENCE";
}

/** Full rules (staff). */
export interface BiddingRulesDto extends PublicBiddingRulesDto {
  incrementScheduleId: string;
  minimumBid: MoneyDto;
  maxBid: MoneyDto | null;
  proxyReductionPolicy: "DISALLOW" | "ALLOW_ABOVE_PRICE";
  proxyCancellationPolicy: "DISALLOW" | "WHEN_NOT_LEADING";
  aggregateLimitPolicy: "NONE" | "MAX_COMMITMENT";
  defaultPerLotLimit: MoneyDto | null;
  reopenPolicy: "DISALLOW" | "UNSOLD_ONLY";
  auctioneerOverridePolicy: "NONE" | "RESERVE_OVERRIDE_WITH_AUTHORIZATION";
  reason: string | null;
  createdAt: string;
  createdBy: { name: string } | null;
}

/** Body of PUT /manage/houses/{h}/auctions/{a}/bidding-rules (creates a new version). */
export interface BiddingRulesInput {
  /** Either an existing schedule of the house, or inline bands (a new immutable schedule is created). */
  incrementScheduleId?: string;
  increments?: IncrementBandDto[];
  minimumBidMinor?: string;
  maxBidMinor?: string | null;
  directBids?: boolean;
  maxBids?: boolean;
  absenteeBids?: boolean;
  jumpBidsAllowed?: boolean;
  offIncrementPolicy?: "REJECT" | "ACCEPT";
  advanceResolution?: "IMMEDIATE" | "AT_OPEN";
  preBidCutoffAt?: string | null;
  proxyReductionPolicy?: "DISALLOW" | "ALLOW_ABOVE_PRICE";
  proxyCancellationPolicy?: "DISALLOW" | "WHEN_NOT_LEADING";
  reserveVisibility?: "HIDDEN" | "SHOW_MET";
  approvalRequired?: boolean;
  aggregateLimitPolicy?: "NONE" | "MAX_COMMITMENT";
  defaultPerLotLimitMinor?: string | null;
  reopenPolicy?: "DISALLOW" | "UNSOLD_ONLY";
  auctioneerOverridePolicy?: "NONE" | "RESERVE_OVERRIDE_WITH_AUTHORIZATION";
  /** Required once bidding has started (audited). */
  reason?: string | null;
}

export interface IncrementScheduleDto {
  id: string;
  name: string;
  bands: IncrementBandDto[];
  createdAt: string;
}

/* ------------------------------------------------------------------ */
/* Public snapshots, history and events                                */
/* ------------------------------------------------------------------ */

export interface LotBiddingSnapshotDto {
  lotNumber: string;
  /** False until the auction house initialised bidding for the sale (no engine state yet). */
  engineEnabled: boolean;
  status: LotStatus;
  currency: string;
  /** First valid bid when there is no accepted bid yet. */
  openingBid: MoneyDto;
  /** Current accepted price (null until the first accepted bid). */
  currentPrice: MoneyDto | null;
  /** Next valid minimum bid; null when the lot does not accept bids. */
  nextMinimumBid: MoneyDto | null;
  bidCount: number;
  /** Null when the auction hides reserve status. Never the reserve amount. */
  reserveStatus: ReserveStatus | null;
  acceptingBids: boolean;
  acceptingAdvanceBids: boolean;
  outcome: LotOutcome | null;
  /** Hammer price of a lot sold by the FIND engine. */
  hammerPrice: MoneyDto | null;
  /** Live closing call while CLOSING: 1 = going once, 2 = going twice; 0 when not closing. */
  closingStage: number;
  /** Last public event sequence of this lot (for gap detection). */
  sequence: number;
  /** Monotonic state version (for stale-state detection; never decreases). */
  stateVersion: number;
  updatedAt: string;
}

export interface AuctionBiddingSnapshotDto {
  auction: {
    houseSlug: string;
    slug: string;
    status: PublicAuctionStatus;
    format: "LIVE" | "TIMED";
    currency: string;
    /** True once the auction house has initialised bidding for this sale. */
    engineEnabled: boolean;
    /** Last public auction-level event sequence. */
    sequence: number;
    stateVersion: number;
  };
  rules: PublicBiddingRulesDto | null;
  lots: LotBiddingSnapshotDto[];
  serverTime: string;
}

export interface PublicBidDto {
  amount: MoneyDto;
  type: BidType;
  source: BidSource;
  /** Public sequence of the BidAccepted / AutomaticBidAccepted event. */
  sequence: number;
  acceptedAt: string;
  /** True only for the authenticated viewer's own bids. */
  isYou: boolean;
  voided: boolean;
}

/** A sanitised public event. `eventId` is an opaque public identifier ("lot:12:7" / "auction:3"). */
export interface PublicAuctionEventDto {
  eventId: string;
  type: string;
  houseSlug: string;
  auctionSlug: string;
  lotNumber: string | null;
  sequence: number;
  stateVersion: number;
  occurredAt: string;
  payload: Record<string, unknown>;
}

export interface PublicEventsPageDto {
  events: PublicAuctionEventDto[];
  /** Highest sequence available right now (the client is synchronised when it reaches it). */
  latestSequence: number;
  hasMore: boolean;
}

/* ------------------------------------------------------------------ */
/* Bidder (authenticated owner only)                                   */
/* ------------------------------------------------------------------ */

export interface MyLotStatusDto {
  lotNumber: string;
  leading: boolean;
  /** The bidder bid on this lot but is not leading. */
  outbid: boolean;
  /** Own maximum (private). Null when there is no active instruction. */
  maxBid: MoneyDto | null;
  maxBidKind: "MAXIMUM" | "FIXED" | null;
  instructionStatus: InstructionStatus | null;
  lastBid: MoneyDto | null;
  won: boolean;
}

export interface BidCommandResultDto {
  commandId: string;
  idempotencyKey: string;
  commandType: string;
  outcome: "ACCEPTED" | "REJECTED";
  code: BiddingErrorCode | null;
  /** True when this response replays an earlier committed outcome of the same key. */
  replayed: boolean;
  lot: LotBiddingSnapshotDto;
  you: MyLotStatusDto;
  committedAt: string;
}

export interface PlaceBidInput {
  amountMinor: string;
  currency: string;
  idempotencyKey: string;
  /** Optional optimistic check: rejected with STALE_STATE when the lot moved on. */
  expectedStateVersion?: number;
}

export interface SetMaxBidInput {
  maxAmountMinor: string;
  currency: string;
  idempotencyKey: string;
  /** "FIXED" = an advance bid at exactly this amount (only while advance bids resolve at open). */
  kind?: "MAXIMUM" | "FIXED";
  expectedStateVersion?: number;
}

export interface CancelMaxBidInput {
  idempotencyKey: string;
}

export interface MyParticipationDto {
  houseSlug: string;
  auctionSlug: string;
  currency: string;
  approvalRequired: boolean;
  registrationStatus: RegistrationStatus | "NOT_REGISTERED" | "NOT_REQUIRED";
  eligible: boolean;
  limits: { aggregate: MoneyDto | null; perLot: MoneyDto | null; perBid: MoneyDto | null };
  exposure: { committed: MoneyDto; available: MoneyDto | null; policy: "NONE" | "MAX_COMMITMENT" };
  lots: MyLotStatusDto[];
}

export interface MyInstructionDto {
  houseSlug: string;
  auctionSlug: string;
  lotNumber: string;
  kind: "MAXIMUM" | "FIXED";
  source: BidSource;
  max: MoneyDto;
  status: InstructionStatus;
  createdAt: string;
  updatedAt: string;
}

/** Outcome of an earlier command looked up by idempotency key (connection-loss recovery). */
export interface CommandLookupDto {
  found: boolean;
  result: BidCommandResultDto | null;
}

/* ------------------------------------------------------------------ */
/* Staff                                                               */
/* ------------------------------------------------------------------ */

export interface ManageLotEngineDto extends LotBiddingSnapshotDto {
  lotId: string;
  title: string;
  /** Present only with `bidding.confidential`. */
  reservePrice?: MoneyDto | null;
  reserveMet?: boolean;
  leader?: { userId: string; name: string } | null;
  activeInstructions?: { bidder: { userId: string; name: string }; max: MoneyDto; kind: "MAXIMUM" | "FIXED"; source: BidSource; prioritySequence: number }[];
  privateSequence: number;
}

export interface AwardDto {
  lotNumber: string;
  winner: { userId: string; name: string };
  hammerPrice: MoneyDto;
  status: "AWAITING_SETTLEMENT" | "VOIDED";
  belowReserveOverride: boolean;
  ruleVersion: number;
  closedAt: string;
}

export interface ManageAuctionEngineDto {
  auctionSlug: string;
  runState: "UPCOMING" | "PRE_BIDDING" | "OPEN" | "PAUSED" | "CLOSED" | "CANCELLED";
  isExternalHistorical: boolean;
  engineEnabled: boolean;
  rules: BiddingRulesDto | null;
  sequence: number;
  stateVersion: number;
  lots: ManageLotEngineDto[];
  awards: AwardDto[];
}

export interface EngineCommandInput {
  command: string;
  idempotencyKey: string;
  reason?: string | null;
  expectedStateVersion?: number;
  /** CLOSE only: sell to the leader although the reserve is not met (needs auction.correct + policy). */
  sellBelowReserve?: boolean;
}

export interface EngineCommandResultDto {
  commandId: string;
  commandType: string;
  outcome: "ACCEPTED" | "REJECTED";
  code: BiddingErrorCode | null;
  replayed: boolean;
  runState: string;
  lot: ManageLotEngineDto | null;
}

export interface CorrectionInput {
  type: CorrectionType;
  /** VOID_BID: the public sequence of the bid to void. */
  bidSequence?: number;
  reason: string;
  idempotencyKey: string;
}

export interface StaffAuctionEventDto {
  eventId: string;
  type: string;
  lotNumber: string | null;
  sequence: number;
  publicSequence: number | null;
  visibility: "PUBLIC" | "PRIVATE";
  stateVersion: number;
  occurredAt: string;
  actorUserId: string | null;
  payload: Record<string, unknown>;
}
