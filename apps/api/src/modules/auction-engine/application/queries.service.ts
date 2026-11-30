/**
 * Read side of the engine: authoritative snapshots, public bid history, public events after a
 * sequence (reconnect recovery) and the authenticated bidder's private status. Snapshots are read
 * from committed state; they never include reserves, maximums or bidder identities.
 */
import { Injectable } from "@nestjs/common";
import type {
  AuctionBiddingSnapshotDto,
  LotBiddingSnapshotDto,
  LotOutcome,
  MyInstructionDto,
  MyLotStatusDto,
  MyParticipationDto,
  PublicAuctionEventDto,
  PublicBidDto,
  PublicEventsPageDto,
  StaffAuctionEventDto,
} from "@find/contracts";
import { Prisma } from "@find/db";
import { PrismaService } from "../../../database/prisma.service.js";
import { publicStatus } from "../../catalog/catalog.mapper.js";
import { eligibilityFrom } from "../domain/eligibility.js";
import { DEFAULT_SCHEDULE } from "../domain/increments.js";
import { type InstructionState, LotEngine, type LotSnapshot } from "../domain/lot-engine.js";
import type { BiddingRules } from "../domain/rules.js";
import type { AuctionRunState, LotState } from "../domain/state-machine.js";
import { commitment, type Tx } from "../infrastructure/engine.repository.js";
import { EngineMetrics } from "./metrics.js";
import { RulesService } from "./rules.service.js";

type Db = Tx | PrismaService["client"];

/** Rules used only to render snapshots of auctions whose engine is not initialised yet. */
const DISPLAY_DEFAULT_RULES: BiddingRules = {
  id: "-",
  version: 0,
  currency: "XXX",
  schedule: DEFAULT_SCHEDULE,
  minimumBidMinor: 0n,
  maxBidMinor: null,
  directBidsEnabled: false,
  proxyBidsEnabled: false,
  absenteeBidsEnabled: false,
  jumpBidsAllowed: true,
  offIncrementPolicy: "REJECT",
  advanceResolution: "IMMEDIATE",
  preBidCutoffAt: null,
  proxyReductionPolicy: "DISALLOW",
  proxyCancellationPolicy: "WHEN_NOT_LEADING",
  reserveVisibility: "HIDDEN",
  approvalRequired: true,
  aggregateLimitPolicy: "MAX_COMMITMENT",
  defaultPerLotLimitMinor: null,
  reopenPolicy: "UNSOLD_ONLY",
  auctioneerOverridePolicy: "NONE",
};

export interface LotStateRow {
  lot_id: string;
  lot_number: string;
  title: string;
  lot_status: LotState;
  starting_price_minor: bigint;
  reserve_price_minor: bigint | null;
  house_id: string;
  auction_id: string;
  currency: string;
  current_price_minor: bigint | null;
  leader_bidder_id: string | null;
  leading_bid_id: string | null;
  bid_count: number | null;
  sequence: bigint | null;
  public_sequence: bigint | null;
  state_version: bigint | null;
  reserve_met: boolean | null;
  outcome: LotOutcome | null;
  closing_stage: number | null;
  updated_at: Date | null;
}

const money = (v: bigint, c: string) => ({ amountMinor: v.toString(), currency: c });

@Injectable()
export class EngineQueries {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rules: RulesService,
    private readonly metrics: EngineMetrics,
  ) {}

  /** Lot rows (with optional engine state) of an auction; `publishedOnly` for public views. */
  async lotRows(db: Db, auctionId: string, opts: { lotId?: string; publishedOnly: boolean }): Promise<LotStateRow[]> {
    const lotFilter = opts.lotId ? Prisma.sql`AND l.id = ${opts.lotId}::uuid` : Prisma.empty;
    const pub = opts.publishedOnly ? Prisma.sql`AND l.publication_status = 'PUBLISHED'` : Prisma.empty;
    return db.$queryRaw<LotStateRow[]>`
      SELECT l.id AS lot_id, l.lot_number, l.title, l.status::text AS lot_status, l.starting_price_minor, l.reserve_price_minor,
             l.house_id, l.auction_id, a.currency, s.current_price_minor, s.leader_bidder_id, s.leading_bid_id, s.bid_count,
             s.sequence, s.public_sequence, s.state_version, s.reserve_met, s.outcome::text AS outcome, s.closing_stage, s.updated_at
        FROM lot l JOIN auction a ON a.id = l.auction_id
        LEFT JOIN lot_bidding_state s ON s.lot_id = l.id
       WHERE l.auction_id = ${auctionId}::uuid ${lotFilter} ${pub}
       ORDER BY l.sort_order
       LIMIT 2000`;
  }

  toSnapshot(row: LotStateRow, rules: BiddingRules | null, auctionState: AuctionRunState, now: Date, instructions: InstructionState[] = []): LotSnapshot {
    return {
      lotId: row.lot_id,
      lotNumber: row.lot_number,
      auctionId: row.auction_id,
      houseId: row.house_id,
      currency: row.currency,
      status: row.lot_status,
      auctionState,
      startingPriceMinor: row.starting_price_minor,
      reserveMinor: row.reserve_price_minor,
      currentPriceMinor: row.current_price_minor,
      leaderBidderId: row.leader_bidder_id,
      leadingBidId: row.leading_bid_id,
      leadingBidSequence: null,
      bidCount: row.bid_count ?? 0,
      sequence: row.sequence ?? 0n,
      publicSequence: row.public_sequence ?? 0n,
      stateVersion: row.state_version ?? 0n,
      reserveMet: row.reserve_met ?? true,
      outcome: row.outcome,
      closingStage: row.closing_stage ?? 0,
      instructions,
    };
    void rules;
    void now;
  }

  /** Public DTO of a lot snapshot (uses the domain's own public view → one definition). */
  publicLot(snapshot: LotSnapshot, rules: BiddingRules | null, now: Date, updatedAt: Date | null): LotBiddingSnapshotDto {
    const r = rules ?? { ...DISPLAY_DEFAULT_RULES, currency: snapshot.currency };
    const engine = new LotEngine(snapshot, r, { now, newId: () => "-", eligibility: () => ({ eligible: false, code: null, issue: null, aggregateLimit: null, perLotLimit: null }) });
    const view = engine.publicView();
    const engineReady = rules !== null;
    return {
      lotNumber: snapshot.lotNumber,
      engineEnabled: engineReady,
      status: snapshot.status,
      currency: snapshot.currency,
      openingBid: money(engine.opening, snapshot.currency),
      currentPrice: view.currentPrice,
      nextMinimumBid: engineReady ? view.nextMinimumBid : null,
      bidCount: view.bidCount,
      reserveStatus: engineReady ? view.reserveStatus : null,
      acceptingBids: engineReady && engine.acceptingBids() && r.directBidsEnabled !== false,
      acceptingAdvanceBids: engineReady && engine.acceptingAdvanceBids(),
      outcome: view.outcome,
      hammerPrice: view.hammerPrice,
      closingStage: view.closingStage,
      sequence: Number(snapshot.publicSequence),
      stateVersion: Number(snapshot.stateVersion),
      updatedAt: (updatedAt ?? now).toISOString(),
    };
  }

  async execInfo(db: Db, auctionId: string): Promise<{ rules: BiddingRules | null; runState: AuctionRunState; now: Date; sequence: bigint; publicSequence: bigint; stateVersion: bigint }> {
    const rows = await db.$queryRaw<{ run_state: AuctionRunState; rule_version_id: string | null; sequence: bigint | null; public_sequence: bigint | null; state_version: bigint | null; now: Date }[]>`
      SELECT a.run_state::text AS run_state, e.rule_version_id, e.sequence, e.public_sequence, e.state_version, now() AS now
        FROM auction a LEFT JOIN auction_execution e ON e.auction_id = a.id WHERE a.id = ${auctionId}::uuid`;
    const r = rows[0]!;
    return { rules: r.rule_version_id ? await this.rules.load(db, r.rule_version_id) : null, runState: r.run_state, now: r.now, sequence: r.sequence ?? 0n, publicSequence: r.public_sequence ?? 0n, stateVersion: r.state_version ?? 0n };
  }

  async lotSnapshot(db: Db, auctionId: string, lotId: string): Promise<LotBiddingSnapshotDto> {
    const info = await this.execInfo(db, auctionId);
    const [row] = await this.lotRows(db, auctionId, { lotId, publishedOnly: false });
    return this.publicLot(this.toSnapshot(row!, info.rules, info.runState, info.now), info.rules, info.now, row!.updated_at);
  }

  async auctionSnapshot(ref: { houseSlug: string; auctionSlug: string; auctionId: string; format: "LIVE" | "TIMED"; currency: string; publicationStatus: string }): Promise<AuctionBiddingSnapshotDto> {
    this.metrics.recoveryRequests++;
    const info = await this.execInfo(this.prisma.client, ref.auctionId);
    const rows = await this.lotRows(this.prisma.client, ref.auctionId, { publishedOnly: true });
    return {
      auction: {
        houseSlug: ref.houseSlug,
        slug: ref.auctionSlug,
        status: publicStatus(ref.publicationStatus, info.runState),
        format: ref.format,
        currency: ref.currency,
        engineEnabled: info.rules !== null,
        sequence: Number(info.publicSequence),
        stateVersion: Number(info.stateVersion),
      },
      rules: info.rules ? this.rules.publicDto(info.rules) : null,
      lots: rows.map((r) => this.publicLot(this.toSnapshot(r, info.rules, info.runState, info.now), info.rules, info.now, r.updated_at)),
      serverTime: info.now.toISOString(),
    };
  }

  /** Public bid history (newest first). Bidder identities are never returned; `isYou` only for the viewer. */
  async bidHistory(lotId: string, viewerId: string | null, limit = 100): Promise<PublicBidDto[]> {
    const rows = await this.prisma.client.$queryRaw<{ amount_minor: bigint; currency: string; bid_type: "DIRECT" | "AUTOMATIC"; source: PublicBidDto["source"]; accepted_at: Date; bidder_id: string | null; voided: boolean; public_sequence: bigint }[]>`
      SELECT b.amount_minor, b.currency, b.bid_type::text AS bid_type, b.source::text AS source, b.accepted_at, b.bidder_id,
             (b.voided_by_correction_id IS NOT NULL) AS voided, e.public_sequence
        FROM bid b JOIN auction_event e ON e.lot_id = b.lot_id AND e.sequence = b.lot_sequence
       WHERE b.lot_id = ${lotId}::uuid
       ORDER BY b.lot_sequence DESC LIMIT ${limit}`;
    return rows.map((r) => ({
      amount: money(r.amount_minor, r.currency),
      type: r.bid_type,
      // An automatic bid is shown as such; the underlying instruction stays private.
      source: r.source,
      sequence: Number(r.public_sequence),
      acceptedAt: r.accepted_at.toISOString(),
      isYou: viewerId !== null && r.bidder_id === viewerId,
      voided: r.voided,
    }));
  }

  /** Public events after a public sequence (lot stream, or auction-level stream when lotId is null). */
  async publicEvents(ref: { houseSlug: string; auctionSlug: string; auctionId: string }, lot: { lotId: string; lotNumber: string } | null, after: number, limit: number): Promise<PublicEventsPageDto> {
    this.metrics.recoveryRequests++;
    const scope = lot ? Prisma.sql`lot_id = ${lot.lotId}::uuid` : Prisma.sql`auction_id = ${ref.auctionId}::uuid AND lot_id IS NULL`;
    const rows = await this.prisma.client.$queryRaw<{ id: string; event_type: string; public_sequence: bigint; state_version: bigint; occurred_at: Date; public_payload: Record<string, unknown> }[]>`
      SELECT id, event_type, public_sequence, state_version, occurred_at, public_payload FROM auction_event
       WHERE ${scope} AND visibility = 'PUBLIC' AND public_sequence > ${BigInt(after)}
       ORDER BY public_sequence LIMIT ${limit + 1}`;
    const latest = await this.prisma.client.$queryRaw<{ latest: bigint | null }[]>`
      SELECT max(public_sequence) AS latest FROM auction_event WHERE ${scope} AND visibility = 'PUBLIC'`;
    return {
      events: rows.slice(0, limit).map((r) => this.toPublicEvent(ref, lot?.lotNumber ?? null, r)),
      latestSequence: Number(latest[0]?.latest ?? 0n),
      hasMore: rows.length > limit,
    };
  }

  toPublicEvent(ref: { houseSlug: string; auctionSlug: string }, lotNumber: string | null, r: { event_type: string; public_sequence: bigint; state_version: bigint; occurred_at: Date; public_payload: Record<string, unknown> | null }): PublicAuctionEventDto {
    const sequence = Number(r.public_sequence);
    return {
      eventId: lotNumber ? `lot:${lotNumber}:${sequence}` : `auction:${sequence}`,
      type: r.event_type,
      houseSlug: ref.houseSlug,
      auctionSlug: ref.auctionSlug,
      lotNumber,
      sequence,
      stateVersion: Number(r.state_version),
      occurredAt: r.occurred_at.toISOString(),
      payload: r.public_payload ?? {},
    };
  }

  /** Staff event history; private payloads only with the confidential permission. */
  async staffEvents(auctionId: string, lotId: string | null, after: number, limit: number, confidential: boolean): Promise<StaffAuctionEventDto[]> {
    const scope = lotId ? Prisma.sql`e.lot_id = ${lotId}::uuid` : Prisma.sql`e.auction_id = ${auctionId}::uuid AND e.lot_id IS NULL`;
    const rows = await this.prisma.client.$queryRaw<{ id: string; event_type: string; lot_number: string | null; sequence: bigint; public_sequence: bigint | null; visibility: "PUBLIC" | "PRIVATE"; state_version: bigint; occurred_at: Date; actor_user_id: string | null; public_payload: Record<string, unknown> | null; private_payload: Record<string, unknown> }[]>`
      SELECT e.id, e.event_type, l.lot_number, e.sequence, e.public_sequence, e.visibility::text AS visibility, e.state_version, e.occurred_at, e.actor_user_id, e.public_payload, e.private_payload
        FROM auction_event e LEFT JOIN lot l ON l.id = e.lot_id
       WHERE ${scope} AND e.sequence > ${BigInt(after)} ORDER BY e.sequence LIMIT ${limit}`;
    return rows.map((r) => ({
      eventId: r.id,
      type: r.event_type,
      lotNumber: r.lot_number,
      sequence: Number(r.sequence),
      publicSequence: r.public_sequence === null ? null : Number(r.public_sequence),
      visibility: r.visibility,
      stateVersion: Number(r.state_version),
      occurredAt: r.occurred_at.toISOString(),
      actorUserId: r.actor_user_id,
      payload: confidential ? { ...(r.public_payload ?? {}), private: r.private_payload } : (r.public_payload ?? {}),
    }));
  }

  /* ------------------------------------------------------------------ */
  /* Bidder-private                                                      */
  /* ------------------------------------------------------------------ */

  async myLotStatus(db: Db, lot: { lotId: string; lotNumber: string; status: LotState; leaderBidderId: string | null; currency: string }, bidderId: string): Promise<MyLotStatusDto> {
    const rows = await db.$queryRaw<{ last_bid: bigint | null; inst_status: string | null; inst_max: bigint | null; inst_kind: "MAXIMUM" | "FIXED" | null }[]>`
      SELECT (SELECT max(amount_minor) FROM bid WHERE lot_id = ${lot.lotId}::uuid AND bidder_id = ${bidderId}::uuid AND voided_by_correction_id IS NULL) AS last_bid,
             i.status::text AS inst_status, i.max_minor AS inst_max, i.kind::text AS inst_kind
        FROM (SELECT 1) one
        LEFT JOIN LATERAL (SELECT status, max_minor, kind FROM proxy_instruction WHERE lot_id = ${lot.lotId}::uuid AND bidder_id = ${bidderId}::uuid
                            ORDER BY (status = 'ACTIVE') DESC, updated_at DESC LIMIT 1) i ON true`;
    const r = rows[0]!;
    const leading = lot.leaderBidderId === bidderId;
    const active = r.inst_status === "ACTIVE";
    return {
      lotNumber: lot.lotNumber,
      leading: leading && lot.status !== "UNSOLD" && lot.status !== "WITHDRAWN" && lot.status !== "CANCELLED",
      outbid: !leading && (r.last_bid !== null || (r.inst_status !== null && r.inst_status !== "CANCELLED" && r.inst_status !== "ACTIVE")),
      maxBid: active && r.inst_max !== null ? money(r.inst_max, lot.currency) : null,
      maxBidKind: active ? r.inst_kind : null,
      instructionStatus: (r.inst_status as MyLotStatusDto["instructionStatus"]) ?? null,
      lastBid: r.last_bid === null ? null : money(r.last_bid, lot.currency),
      won: lot.status === "SOLD" && leading,
    };
  }

  async myParticipation(ref: { houseSlug: string; auctionSlug: string; auctionId: string; currency: string }, bidderId: string): Promise<MyParticipationDto> {
    const info = await this.execInfo(this.prisma.client, ref.auctionId);
    const [user, reg] = await Promise.all([
      this.prisma.client.user.findUniqueOrThrow({ where: { id: bidderId }, select: { status: true, emailVerified: true } }),
      this.prisma.client.bidderRegistration.findUnique({ where: { auctionId_userId: { auctionId: ref.auctionId, userId: bidderId } }, select: { status: true, biddingLimitMinor: true, perLotLimitMinor: true } }),
    ]);
    const approvalRequired = info.rules?.approvalRequired ?? true;
    const elig = eligibilityFrom({ approvalRequired, userActive: user.status === "ACTIVE", emailVerified: user.emailVerified, registration: reg });
    const committed = await commitment(this.prisma.client, ref.auctionId, bidderId, null);
    const c = ref.currency;
    const aggregate = info.rules?.aggregateLimitPolicy === "NONE" ? null : (reg?.biddingLimitMinor ?? null);
    const lots = await this.prisma.client.$queryRaw<{ lot_id: string; lot_number: string; status: LotState; leader_bidder_id: string | null }[]>`
      SELECT l.id AS lot_id, l.lot_number, l.status::text AS status, s.leader_bidder_id
        FROM lot l LEFT JOIN lot_bidding_state s ON s.lot_id = l.id
       WHERE l.auction_id = ${ref.auctionId}::uuid AND (
             s.leader_bidder_id = ${bidderId}::uuid
          OR EXISTS (SELECT 1 FROM bid b WHERE b.lot_id = l.id AND b.bidder_id = ${bidderId}::uuid)
          OR EXISTS (SELECT 1 FROM proxy_instruction p WHERE p.lot_id = l.id AND p.bidder_id = ${bidderId}::uuid))
       ORDER BY l.sort_order LIMIT 500`;
    return {
      houseSlug: ref.houseSlug,
      auctionSlug: ref.auctionSlug,
      currency: c,
      approvalRequired,
      registrationStatus: reg?.status ?? (approvalRequired ? "NOT_REGISTERED" : "NOT_REQUIRED"),
      eligible: elig.eligible,
      limits: {
        aggregate: aggregate === null ? null : money(aggregate, c),
        perLot: (reg?.perLotLimitMinor ?? info.rules?.defaultPerLotLimitMinor ?? null) === null ? null : money((reg?.perLotLimitMinor ?? info.rules?.defaultPerLotLimitMinor)!, c),
        perBid: info.rules?.maxBidMinor ? money(info.rules.maxBidMinor, c) : null,
      },
      exposure: { committed: money(committed, c), available: aggregate === null ? null : money(aggregate > committed ? aggregate - committed : 0n, c), policy: info.rules?.aggregateLimitPolicy ?? "MAX_COMMITMENT" },
      lots: await Promise.all(lots.map((l) => this.myLotStatus(this.prisma.client, { lotId: l.lot_id, lotNumber: l.lot_number, status: l.status, leaderBidderId: l.leader_bidder_id, currency: c }, bidderId))),
    };
  }

  async myInstructions(bidderId: string): Promise<MyInstructionDto[]> {
    const rows = await this.prisma.client.proxyInstruction.findMany({
      where: { bidderId },
      orderBy: { updatedAt: "desc" },
      take: 200,
      select: { kind: true, source: true, maxMinor: true, currency: true, status: true, createdAt: true, updatedAt: true, lot: { select: { lotNumber: true } }, auction: { select: { slug: true, isSandbox: true, house: { select: { slug: true } } } } },
    });
    return rows
      .filter((r) => !r.auction.isSandbox)
      .map((r) => ({ houseSlug: r.auction.house.slug, auctionSlug: r.auction.slug, lotNumber: r.lot.lotNumber, kind: r.kind, source: r.source, max: money(r.maxMinor, r.currency), status: r.status, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString() }));
  }
}
