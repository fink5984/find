/**
 * Package 04: live auction studio contracts.
 *
 * The Phase 03 engine stays the only authority for prices, accepted bids, leaders, increments,
 * reserves, limits, lot closure and awards. These DTOs carry the engine's values unchanged; the
 * live layer adds session orchestration (status, queue, operator control), floor and telephone
 * representation and broadcasting. Public DTOs never carry internal ids, bidder identities,
 * maximums, reserves or stream credentials.
 */
import type { BidSource, LotBiddingSnapshotDto } from "./bidding.js";
import type { ImageDto, LotStatus, MoneyDto } from "./index.js";

/* ------------------------------------------------------------------ */
/* Enumerations                                                        */
/* ------------------------------------------------------------------ */

/**
 * Session status as presented to every interface. PREPARING/READY are the session's own
 * preparation state; LIVE/PAUSED/COMPLETED/CANCELLED are DERIVED from the engine's
 * `auction.run_state` (OPEN/PAUSED/CLOSED/CANCELLED) and never stored twice.
 */
export const LIVE_SESSION_STATUSES = ["PREPARING", "READY", "LIVE", "PAUSED", "COMPLETED", "CANCELLED"] as const;
export type LiveSessionStatus = (typeof LIVE_SESSION_STATUSES)[number];

export const LIVE_SESSION_KINDS = ["PRODUCTION", "REHEARSAL", "SIMULATION"] as const;
export type LiveSessionKind = (typeof LIVE_SESSION_KINDS)[number];

export const LIVE_STAFF_ROLES = ["AUCTIONEER", "CLERK", "SECONDARY_OPERATOR", "SUPERVISOR", "OBSERVER", "BROADCASTER"] as const;
export type LiveStaffRole = (typeof LIVE_STAFF_ROLES)[number];

export const LIVE_QUEUE_STATES = ["PENDING", "SKIPPED", "ACTIVE", "DONE"] as const;
export type LiveQueueState = (typeof LIVE_QUEUE_STATES)[number];

export const BROADCAST_STATUSES = ["OFFLINE", "CONNECTING", "LIVE", "RECONNECTING", "BROADCAST_PAUSED", "BROADCAST_ENDED"] as const;
export type BroadcastStatus = (typeof BROADCAST_STATUSES)[number];

export const BROADCAST_FAILURE_POLICIES = ["CONTINUE_WITH_WARNING", "REQUEST_INTERVENTION", "PAUSE_AUCTION"] as const;
export type BroadcastFailurePolicy = (typeof BROADCAST_FAILURE_POLICIES)[number];

export const HALL_DISPLAY_MODES = ["IMAGE", "PRICE", "COMBINED", "VIDEO"] as const;
export type HallDisplayMode = (typeof HALL_DISPLAY_MODES)[number];

export const LIVE_PHONE_STATUSES = ["SCHEDULED", "READY", "CONNECTED", "DONE", "CANCELLED"] as const;
export type LivePhoneStatus = (typeof LIVE_PHONE_STATUSES)[number];

/** Operator commands of the live studio. Each maps to exactly one Phase 03 engine command. */
export const LIVE_COMMANDS = [
  "START", // engine START (auction OPEN)
  "PAUSE", // engine auction PAUSE
  "RESUME", // engine auction RESUME
  "END", // engine COMPLETE
  "OPEN_LOT", // engine lot OPEN (+ session pointer); refused while another lot is live
  "GOING_ONCE", // engine BEGIN_CLOSING (closing stage 1)
  "GOING_TWICE", // engine GOING_TWICE (closing stage 2)
  "SELL", // engine CLOSE, only from going twice at the state version the operator saw
  "PASS", // engine PASS
  "WITHDRAW", // engine WITHDRAW
  "REOPEN", // engine REOPEN (auction.correct)
] as const;
export type LiveCommand = (typeof LIVE_COMMANDS)[number];

export const LIVE_QUEUE_ACTIONS = ["MOVE", "SKIP", "RESTORE"] as const;
export type LiveQueueAction = (typeof LIVE_QUEUE_ACTIONS)[number];

export const LIVE_CONTROL_ACTIONS = ["ACQUIRE", "RENEW", "RELEASE", "TRANSFER", "TAKEOVER"] as const;
export type LiveControlAction = (typeof LIVE_CONTROL_ACTIONS)[number];

/* ------------------------------------------------------------------ */
/* Shared views                                                        */
/* ------------------------------------------------------------------ */

export interface LiveLotCardDto {
  lotNumber: string;
  title: string;
  status: LotStatus;
  primaryImage: ImageDto | null;
  estimateLow: MoneyDto | null;
  estimateHigh: MoneyDto | null;
  /** Engine hammer price of a lot sold in this session. */
  hammerPrice: MoneyDto | null;
  /** Execution position in the session queue (1-based); catalogue numbers never change. */
  position: number;
  queueState: LiveQueueState;
}

/** A public accepted bid. Never the bidder's identity or maximum. */
export interface LiveBidDto {
  sequence: number;
  amount: MoneyDto;
  /** Null when the house hides bid sources from the public. */
  source: BidSource | null;
  automatic: boolean;
  occurredAt: string;
}

export interface LiveCurrentLotDto {
  lotNumber: string;
  title: string;
  description: string | null;
  conditionReport: string | null;
  images: ImageDto[];
  estimateLow: MoneyDto | null;
  estimateHigh: MoneyDto | null;
  startingPrice: MoneyDto;
  /** The engine's authoritative lot state (price, next minimum, status, closing call…). */
  bidding: LotBiddingSnapshotDto;
  recentBids: LiveBidDto[];
}

export interface BroadcastStateDto {
  /** Persisted broadcast lifecycle; LIVE only while the provider reports an active publisher. */
  status: BroadcastStatus;
  /** False when no media provider is configured on this platform (no stream can exist). */
  available: boolean;
  mode: "BROWSER" | "INGRESS" | null;
  since: string | null;
}

export interface LiveProgressDto {
  total: number;
  completed: number;
  sold: number;
  unsold: number;
  withdrawn: number;
  remaining: number;
  /** 1-based queue position of the current lot, null before the first lot. */
  currentPosition: number | null;
}

/** Public live room (buyer). One authoritative snapshot; events only accelerate it. */
export interface LiveRoomDto {
  house: { slug: string; name: string; logoUrl: string | null };
  auction: { slug: string; title: string; currency: string; timezone: string };
  status: LiveSessionStatus;
  /** Session event sequence (gap detection of `live-event` messages). */
  sequence: number;
  stateVersion: number;
  currentLot: LiveCurrentLotDto | null;
  progress: LiveProgressDto;
  upcoming: LiveLotCardDto[];
  recent: LiveLotCardDto[];
  broadcast: BroadcastStateDto;
  publicBidSources: boolean;
  serverTime: string;
}

/** Buyer-facing list entry of the live auctions currently running. */
export interface LiveAuctionListItemDto {
  houseSlug: string;
  houseName: string;
  auctionSlug: string;
  title: string;
  status: LiveSessionStatus;
  currentLotNumber: string | null;
  broadcastStatus: BroadcastStatus;
}

export interface LiveEventDto {
  sequence: number;
  type: string;
  occurredAt: string;
  payload: Record<string, unknown>;
}

export interface LiveEventsPageDto {
  events: LiveEventDto[];
  lastSequence: number;
}

/* ------------------------------------------------------------------ */
/* Staff views                                                         */
/* ------------------------------------------------------------------ */

export interface LiveLeaseDto {
  holder: { userId: string; name: string } | null;
  /** True when the caller (this browser client) holds control. */
  heldByYou: boolean;
  expiresAt: string | null;
  version: number;
  ttlSeconds: number;
}

export interface LiveStaffMemberDto {
  userId: string;
  name: string;
  role: LiveStaffRole;
}

export interface LiveQueueEntryDto extends LiveLotCardDto {
  reservePresent: boolean;
  phoneBidders: number;
  advanceInstructions: number;
}

export interface LivePaddleDto {
  id: string;
  paddleNumber: string;
  bidder: { userId: string; name: string };
  identityVerified: boolean;
  approved: boolean;
}

export interface LivePhoneAssignmentDto {
  id: string;
  lotNumber: string;
  bidder: { userId: string; name: string };
  staff: { userId: string; name: string };
  status: LivePhoneStatus;
  approved: boolean;
}

export interface LiveWarningDto {
  code: string;
  severity: "INFO" | "WARNING" | "CRITICAL";
}

export interface LiveCurrentLotStaffDto {
  reserve: MoneyDto | null;
  reserveMet: boolean | null;
  leader: { userId: string; name: string; paddleNumber: string | null; source: BidSource | null } | null;
  activeInstructions: number;
  phoneAssignments: LivePhoneAssignmentDto[];
  /** Recent bids with sources and (confidential) bidder names. */
  bids: (LiveBidDto & { bidderName: string | null; paddleNumber: string | null; enteredBy: string | null })[];
}

/** Measured values only; null when not measurable in this environment. */
export interface LiveMetricsDto {
  /** Media viewers reported by the provider (null without a provider). */
  mediaViewers: number | null;
  /** Server-sent-event subscribers of this API instance (per instance, measured). */
  roomSubscribersThisInstance: number;
  approvedBidders: number;
  outboxBacklog: number | null;
  realtimeConnected: boolean;
}

export interface StaffLiveSessionDto {
  exists: boolean;
  kind: LiveSessionKind | null;
  status: LiveSessionStatus;
  auction: { slug: string; title: string; currency: string; timezone: string; isSandbox: boolean; isExternalHistorical: boolean };
  sequence: number;
  stateVersion: number;
  settings: { autoAdvanceSeconds: number | null; broadcastFailurePolicy: BroadcastFailurePolicy; publicBidSources: boolean; acceptancePolicy: "AUTOMATIC" };
  lease: LiveLeaseDto;
  staff: LiveStaffMemberDto[];
  currentLot: (LiveCurrentLotDto & { staff: LiveCurrentLotStaffDto | null }) | null;
  nextLot: LiveLotCardDto | null;
  queue: LiveQueueEntryDto[];
  progress: LiveProgressDto;
  broadcast: BroadcastStateDto & { roomName: string | null; publisher: string | null };
  warnings: LiveWarningDto[];
  metrics: LiveMetricsDto;
  you: { userId: string; canOperate: boolean; canCorrect: boolean; canManage: boolean; canBroadcast: boolean; canEnterFloorBids: boolean; canEnterPhoneBids: boolean; canSeeConfidential: boolean; canSupervise: boolean };
  serverTime: string;
}

export interface PreparationCheckDto {
  code: string;
  severity: "BLOCKING" | "WARNING";
  ok: boolean;
  /** Safe, non-confidential detail (counts, codes). */
  detail: Record<string, string | number | boolean> | null;
}

export interface PreparationDto {
  status: LiveSessionStatus;
  checks: PreparationCheckDto[];
  blocking: number;
  warnings: number;
  ready: boolean;
}

/* ------------------------------------------------------------------ */
/* Inputs and results                                                  */
/* ------------------------------------------------------------------ */

export interface CreateLiveSessionInput {
  autoAdvanceSeconds?: number | null;
  broadcastFailurePolicy?: BroadcastFailurePolicy;
  publicBidSources?: boolean;
}

export interface LiveCommandInput {
  command: LiveCommand;
  idempotencyKey: string;
  /** Browser client holding the operator lease. */
  clientId: string;
  lotNumber?: string;
  /** Lot state version the operator saw (required for SELL and PASS). */
  expectedStateVersion?: number;
  reason?: string;
  /** SELL below the reserve: auction.correct + reason (recorded as a RESERVE_OVERRIDE correction). */
  sellBelowReserve?: boolean;
}

export interface LiveCommandResultDto {
  outcome: "ACCEPTED" | "REJECTED";
  code: string | null;
  replayed: boolean;
  command: LiveCommand;
  lotNumber: string | null;
  lot: LotBiddingSnapshotDto | null;
  status: LiveSessionStatus;
}

export interface StaffBidInput {
  idempotencyKey: string;
  clientId: string;
  amountMinor: string;
  currency: string;
  expectedStateVersion?: number;
  /** FLOOR */
  paddleNumber?: string;
  /** TELEPHONE */
  phoneAssignmentId?: string;
}

export interface LiveQueueInput {
  action: LiveQueueAction;
  lotNumber: string;
  clientId: string;
  /** MOVE: 1-based target position among the queue. */
  toPosition?: number;
}

export interface LiveControlInput {
  action: LiveControlAction;
  clientId: string;
  toUserId?: string;
  reason?: string;
}

export interface RegisterPaddleInput {
  bidderUserId: string;
  paddleNumber: string;
  identityVerified: boolean;
}

export interface CreatePhoneAssignmentInput {
  bidderUserId: string;
  staffUserId: string;
  lotNumbers: string[];
}

export interface EligibleBidderDto {
  userId: string;
  name: string;
  emailMasked: string;
  approved: boolean;
  paddleNumber: string | null;
}

export interface MediaTokenDto {
  /** WebSocket URL of the media server (wss:// in production). */
  url: string;
  token: string;
  roomName: string;
  identity: string;
  canPublish: boolean;
  expiresAt: string;
}

export interface IngressInfoDto {
  /** Only for authorised staff; never in public responses or logs. */
  url: string;
  streamKey: string;
  inputType: "RTMP" | "WHIP";
  status: string;
  ingressId: string;
}

export interface HallDisplayAccessDto {
  id: string;
  label: string;
  mode: HallDisplayMode;
  createdAt: string;
  expiresAt: string;
  revoked: boolean;
  lastSeenAt: string | null;
}

/** Returned once on creation: the secret is never stored or shown again. */
export interface HallDisplayCreatedDto extends HallDisplayAccessDto {
  secret: string;
}

/** Display-only state of the hall screen: no controls, identities, maximums or reserves. */
export interface HallDisplayStateDto {
  house: { name: string; logoUrl: string | null };
  auction: { title: string; currency: string };
  mode: HallDisplayMode;
  status: LiveSessionStatus;
  sequence: number;
  currentLot: { lotNumber: string; title: string; image: ImageDto | null; bidding: LotBiddingSnapshotDto } | null;
  broadcast: BroadcastStateDto;
  serverTime: string;
}
