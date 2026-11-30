/**
 * Read side of the live studio: ONE snapshot builder shared by the buyer room, the clerk studio,
 * the auctioneer view and the hall display. Financial values come from the engine's own public
 * view (EngineQueries.lotSnapshot); confidential data (reserve, leader identity, maximum counts,
 * bid entry staff) is added only for staff with `bidding.confidential`.
 */
import { Inject, Injectable } from "@nestjs/common";
import type { BidSource, BroadcastStateDto, HallDisplayMode, HallDisplayStateDto, ImageDto, LiveBidDto, LiveCurrentLotDto, LiveCurrentLotStaffDto, LiveLotCardDto, LivePhoneAssignmentDto, LiveProgressDto, LiveQueueEntryDto, LiveRoomDto, LiveSessionStatus, MoneyDto } from "@find/contracts";
import { APP_CONFIG, type AppConfig } from "../../../config/app-config.js";
import { PrismaService } from "../../../database/prisma.service.js";
import { EngineQueries } from "../../auction-engine/application/queries.service.js";
import { MediaUrlService } from "../../media/media-url.service.js";
import { deriveStatus, type LotState, progressOf } from "../domain/live-domain.js";
import { MEDIA_PROVIDER, type MediaProvider } from "../media/media-provider.js";

const money = (v: bigint | null, c: string): MoneyDto | null => (v === null ? null : { amountMinor: v.toString(), currency: c });

export interface SessionInfo {
  id: string;
  houseId: string;
  auctionId: string;
  kind: "PRODUCTION" | "REHEARSAL" | "SIMULATION";
  prepStatus: "PREPARING" | "READY";
  currentLotId: string | null;
  sequence: bigint;
  stateVersion: bigint;
  publicBidSources: boolean;
  autoAdvanceSeconds: number | null;
  broadcastFailurePolicy: string;
  runState: "UPCOMING" | "PRE_BIDDING" | "OPEN" | "PAUSED" | "CLOSED" | "CANCELLED";
  status: LiveSessionStatus;
  house: { slug: string; name: string; logoUrl: string | null };
  auction: { slug: string; title: string; currency: string; timezone: string; isSandbox: boolean; isExternalHistorical: boolean };
}

interface CardRow {
  lot_id: string;
  position: number;
  state: "PENDING" | "SKIPPED" | "ACTIVE" | "DONE";
  lot_number: string;
  title: string;
  status: LotState;
  estimate_low_minor: bigint | null;
  estimate_high_minor: bigint | null;
  outcome: string | null;
  current_price_minor: bigint | null;
  storage_key: string | null;
  thumb_key: string | null;
  width: number | null;
  height: number | null;
  alt_text: string | null;
  reserve_present: boolean;
  phones: bigint;
  instructions: bigint;
}

@Injectable()
export class LiveQueries {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: EngineQueries,
    private readonly media: MediaUrlService,
    @Inject(MEDIA_PROVIDER) private readonly provider: MediaProvider,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async sessionByAuction(auctionId: string): Promise<SessionInfo | null> {
    const rows = await this.prisma.client.$queryRaw<
      { id: string; house_id: string; auction_id: string; kind: SessionInfo["kind"]; prep_status: SessionInfo["prepStatus"]; current_lot_id: string | null; sequence: bigint; state_version: bigint; public_bid_sources: boolean; auto_advance_seconds: number | null; broadcast_failure_policy: string; run_state: SessionInfo["runState"]; house_slug: string; house_name: string; logo_key: string | null; logo_status: string | null; a_slug: string; a_title: string; currency: string; timezone: string; is_sandbox: boolean; is_external_historical: boolean }[]
    >`SELECT s.id, s.house_id, s.auction_id, s.kind::text AS kind, s.prep_status::text AS prep_status, s.current_lot_id, s.sequence, s.state_version,
             s.public_bid_sources, s.auto_advance_seconds, s.broadcast_failure_policy, a.run_state::text AS run_state,
             h.slug AS house_slug, h.name AS house_name, m.display_key AS logo_key, m.status::text AS logo_status,
             a.slug AS a_slug, a.title AS a_title, a.currency, a.timezone, a.is_sandbox, a.is_external_historical
        FROM live_session s JOIN auction a ON a.id = s.auction_id JOIN auction_house h ON h.id = s.house_id
        LEFT JOIN media_asset m ON m.id = h.logo_asset_id
       WHERE s.auction_id = ${auctionId}::uuid`;
    const r = rows[0];
    if (!r) return null;
    return {
      id: r.id,
      houseId: r.house_id,
      auctionId: r.auction_id,
      kind: r.kind,
      prepStatus: r.prep_status,
      currentLotId: r.current_lot_id,
      sequence: r.sequence,
      stateVersion: r.state_version,
      publicBidSources: r.public_bid_sources,
      autoAdvanceSeconds: r.auto_advance_seconds,
      broadcastFailurePolicy: r.broadcast_failure_policy,
      runState: r.run_state,
      status: deriveStatus(r.prep_status, r.run_state),
      house: { slug: r.house_slug, name: r.house_name, logoUrl: r.logo_status === "READY" && r.logo_key ? this.media.url(r.logo_key) : null },
      auction: { slug: r.a_slug, title: r.a_title, currency: r.currency, timezone: r.timezone, isSandbox: r.is_sandbox, isExternalHistorical: r.is_external_historical },
    };
  }

  async cards(sessionId: string): Promise<CardRow[]> {
    return this.prisma.client.$queryRaw<CardRow[]>`
      SELECT q.lot_id, q.position, q.state::text AS state, l.lot_number, l.title, l.status::text AS status,
             l.estimate_low_minor, l.estimate_high_minor, s.outcome::text AS outcome, s.current_price_minor,
             img.storage_key, img.thumb_key, img.width, img.height, img.alt_text,
             (l.reserve_price_minor IS NOT NULL AND l.reserve_price_minor > 0) AS reserve_present,
             (SELECT count(*) FROM live_phone_assignment p WHERE p.lot_id = l.id AND p.session_id = q.session_id AND p.status <> 'CANCELLED') AS phones,
             (SELECT count(*) FROM proxy_instruction i WHERE i.lot_id = l.id AND i.status = 'ACTIVE') AS instructions
        FROM live_queue_entry q
        JOIN lot l ON l.id = q.lot_id
        LEFT JOIN lot_bidding_state s ON s.lot_id = l.id
        LEFT JOIN LATERAL (SELECT storage_key, thumb_key, width, height, alt_text FROM lot_image li WHERE li.lot_id = l.id ORDER BY li.position LIMIT 1) img ON true
       WHERE q.session_id = ${sessionId}::uuid
       ORDER BY q.position`;
  }

  private image(r: { storage_key: string | null; thumb_key: string | null; width: number | null; height: number | null; alt_text: string | null }, alt: string): ImageDto | null {
    if (!r.storage_key || !r.width || !r.height) return null;
    return this.media.toDto({ storageKey: r.storage_key, thumbKey: r.thumb_key, width: r.width, height: r.height, altText: r.alt_text }, alt);
  }

  card(r: CardRow, currency: string): LiveLotCardDto {
    return {
      lotNumber: r.lot_number,
      title: r.title,
      status: r.status,
      primaryImage: this.image(r, r.title),
      estimateLow: money(r.estimate_low_minor, currency),
      estimateHigh: money(r.estimate_high_minor, currency),
      hammerPrice: r.status === "SOLD" ? money(r.current_price_minor, currency) : null,
      position: r.position + 1,
      queueState: r.state,
    };
  }

  progress(rows: CardRow[], currentLotId: string | null): LiveProgressDto {
    const p = progressOf(rows.map((r) => ({ lotStatus: r.status })));
    const cur = currentLotId ? rows.find((r) => r.lot_id === currentLotId) : undefined;
    return { ...p, currentPosition: cur ? cur.position + 1 : null };
  }

  async broadcastState(sessionId: string): Promise<BroadcastStateDto & { roomName: string | null; publisher: string | null; id: string | null; version: number }> {
    const rows = await this.prisma.client.$queryRaw<{ id: string; status: BroadcastStateDto["status"]; publisher_mode: "BROWSER" | "INGRESS"; started_at: Date | null; last_status_at: Date; room_name: string; publisher_name: string | null; version: number }[]>`
      SELECT b.id, b.status::text AS status, b.publisher_mode::text AS publisher_mode, b.started_at, b.last_status_at, b.room_name, u.name AS publisher_name, b.version
        FROM broadcast_session b LEFT JOIN app_user u ON u.id = b.publisher_user_id
       WHERE b.session_id = ${sessionId}::uuid
       ORDER BY (b.status <> 'BROADCAST_ENDED') DESC, b.created_at DESC LIMIT 1`;
    const b = rows[0];
    if (!b) return { status: "OFFLINE", available: this.provider.available, mode: null, since: null, roomName: null, publisher: null, id: null, version: 0 };
    return { status: b.status, available: this.provider.available, mode: b.publisher_mode, since: b.last_status_at.toISOString(), roomName: b.room_name, publisher: b.publisher_name, id: b.id, version: b.version };
  }

  /** Recent accepted, non-voided bids of a lot; sources hidden from the public when configured. */
  async recentBids(lotId: string, currency: string, showSource: boolean, limit = 12): Promise<(LiveBidDto & { bidderName: string | null; paddleNumber: string | null; enteredBy: string | null; bidderId: string | null })[]> {
    const rows = await this.prisma.client.$queryRaw<{ amount_minor: bigint; source: BidSource; bid_type: string; accepted_at: Date; public_sequence: bigint | null; bidder_id: string | null; bidder_name: string | null; paddle: string | null; entered_by: string | null }[]>`
      SELECT b.amount_minor, b.source::text AS source, b.bid_type::text AS bid_type, b.accepted_at, e.public_sequence, b.bidder_id,
             u.name AS bidder_name,
             (SELECT p.paddle_number FROM live_paddle p WHERE p.bidder_user_id = b.bidder_id AND p.revoked_at IS NULL AND p.session_id = (SELECT id FROM live_session WHERE auction_id = b.auction_id) LIMIT 1) AS paddle,
             CASE WHEN c.actor_user_id IS DISTINCT FROM b.bidder_id THEN cu.name ELSE NULL END AS entered_by
        FROM bid b
        LEFT JOIN auction_event e ON e.lot_id = b.lot_id AND e.sequence = b.lot_sequence
        LEFT JOIN app_user u ON u.id = b.bidder_id
        LEFT JOIN auction_command c ON c.id = b.command_id
        LEFT JOIN app_user cu ON cu.id = c.actor_user_id
       WHERE b.lot_id = ${lotId}::uuid AND b.voided_by_correction_id IS NULL
       ORDER BY b.lot_sequence DESC LIMIT ${limit}`;
    return rows.map((r) => ({
      sequence: Number(r.public_sequence ?? 0n),
      amount: { amountMinor: r.amount_minor.toString(), currency },
      source: showSource ? r.source : null,
      automatic: r.bid_type === "AUTOMATIC",
      occurredAt: r.accepted_at.toISOString(),
      bidderName: r.bidder_name,
      paddleNumber: r.paddle,
      enteredBy: r.entered_by,
      bidderId: r.bidder_id,
    }));
  }

  async currentLot(s: SessionInfo, lotId: string, publicView: boolean): Promise<LiveCurrentLotDto | null> {
    const lot = await this.prisma.client.lot.findFirst({
      where: { id: lotId, houseId: s.houseId },
      select: { lotNumber: true, title: true, description: true, conditionReport: true, startingPriceMinor: true, estimateLowMinor: true, estimateHighMinor: true, images: { orderBy: { position: "asc" }, select: { storageKey: true, thumbKey: true, width: true, height: true, altText: true } } },
    });
    if (!lot) return null;
    const c = s.auction.currency;
    const [bidding, bids] = await Promise.all([this.engine.lotSnapshot(this.prisma.client, s.auctionId, lotId), this.recentBids(lotId, c, !publicView || s.publicBidSources)]);
    return {
      lotNumber: lot.lotNumber,
      title: lot.title,
      description: lot.description,
      conditionReport: lot.conditionReport,
      images: lot.images.map((i) => this.media.toDto(i, lot.title)),
      estimateLow: money(lot.estimateLowMinor, c),
      estimateHigh: money(lot.estimateHighMinor, c),
      startingPrice: money(lot.startingPriceMinor, c)!,
      bidding,
      recentBids: bids.map(({ sequence, amount, source, automatic, occurredAt }) => ({ sequence, amount, source, automatic, occurredAt })),
    };
  }

  async room(s: SessionInfo, publicView: boolean): Promise<LiveRoomDto> {
    const rows = await this.cards(s.id);
    const curIdx = s.currentLotId ? rows.findIndex((r) => r.lot_id === s.currentLotId) : -1;
    const upcoming = rows.filter((r) => r.state === "PENDING" && (r.status === "QUEUED" || r.status === "PRE_BIDDING")).slice(0, 8);
    const recent = rows.filter((r) => r.state === "DONE" && r.lot_id !== s.currentLotId).slice(-6).reverse();
    const b = await this.broadcastState(s.id);
    return {
      house: s.house,
      auction: { slug: s.auction.slug, title: s.auction.title, currency: s.auction.currency, timezone: s.auction.timezone },
      status: s.status,
      sequence: Number(s.sequence),
      stateVersion: Number(s.stateVersion),
      currentLot: curIdx >= 0 ? await this.currentLot(s, s.currentLotId!, publicView) : null,
      progress: this.progress(rows, s.currentLotId),
      upcoming: upcoming.map((r) => this.card(r, s.auction.currency)),
      recent: recent.map((r) => this.card(r, s.auction.currency)),
      broadcast: { status: b.status, available: b.available, mode: b.mode, since: b.since },
      publicBidSources: s.publicBidSources,
      serverTime: new Date().toISOString(),
    };
  }

  queueEntries(rows: CardRow[], currency: string): LiveQueueEntryDto[] {
    return rows.map((r) => ({ ...this.card(r, currency), reservePresent: r.reserve_present, phoneBidders: Number(r.phones), advanceInstructions: Number(r.instructions) }));
  }

  async phoneAssignments(sessionId: string, lotId: string | null): Promise<LivePhoneAssignmentDto[]> {
    const rows = await this.prisma.client.$queryRaw<{ id: string; lot_number: string; bidder_id: string; bidder_name: string; staff_id: string; staff_name: string; status: LivePhoneAssignmentDto["status"]; approved: boolean }[]>`
      SELECT p.id, l.lot_number, p.bidder_user_id AS bidder_id, bu.name AS bidder_name, p.staff_user_id AS staff_id, su.name AS staff_name, p.status::text AS status,
             EXISTS (SELECT 1 FROM bidder_registration r JOIN live_session s ON s.auction_id = r.auction_id WHERE s.id = p.session_id AND r.user_id = p.bidder_user_id AND r.status = 'APPROVED') AS approved
        FROM live_phone_assignment p JOIN lot l ON l.id = p.lot_id JOIN app_user bu ON bu.id = p.bidder_user_id JOIN app_user su ON su.id = p.staff_user_id
       WHERE p.session_id = ${sessionId}::uuid AND p.status <> 'CANCELLED' AND (${lotId}::uuid IS NULL OR p.lot_id = ${lotId}::uuid)
       ORDER BY l.sort_order, p.created_at`;
    return rows.map((r) => ({ id: r.id, lotNumber: r.lot_number, bidder: { userId: r.bidder_id, name: r.bidder_name }, staff: { userId: r.staff_id, name: r.staff_name }, status: r.status, approved: r.approved }));
  }

  /** Confidential current-lot view for authorised staff. */
  async currentLotStaff(s: SessionInfo, lotId: string): Promise<LiveCurrentLotStaffDto> {
    const c = s.auction.currency;
    const rows = await this.prisma.client.$queryRaw<{ reserve: bigint | null; reserve_met: boolean | null; leader_id: string | null; leader_name: string | null; instructions: bigint }[]>`
      SELECT l.reserve_price_minor AS reserve, st.reserve_met, st.leader_bidder_id AS leader_id, u.name AS leader_name,
             (SELECT count(*) FROM proxy_instruction i WHERE i.lot_id = l.id AND i.status = 'ACTIVE') AS instructions
        FROM lot l LEFT JOIN lot_bidding_state st ON st.lot_id = l.id LEFT JOIN app_user u ON u.id = st.leader_bidder_id
       WHERE l.id = ${lotId}::uuid`;
    const r = rows[0]!;
    const bids = await this.recentBids(lotId, c, true, 20);
    const leaderBid = bids.find((b) => b.bidderId === r.leader_id) ?? null;
    return {
      reserve: r.reserve !== null && r.reserve > 0n ? money(r.reserve, c) : null,
      reserveMet: r.reserve !== null && r.reserve > 0n ? r.reserve_met : null,
      leader: r.leader_id ? { userId: r.leader_id, name: r.leader_name ?? "", paddleNumber: leaderBid?.paddleNumber ?? null, source: leaderBid?.source ?? null } : null,
      activeInstructions: Number(r.instructions),
      phoneAssignments: await this.phoneAssignments(s.id, lotId),
      bids: bids.map(({ bidderId: _b, ...rest }) => rest),
    };
  }

  async hall(s: SessionInfo, mode: HallDisplayMode): Promise<HallDisplayStateDto> {
    const b = await this.broadcastState(s.id);
    let currentLot: HallDisplayStateDto["currentLot"] = null;
    if (s.currentLotId) {
      const cur = await this.currentLot(s, s.currentLotId, true);
      if (cur) currentLot = { lotNumber: cur.lotNumber, title: cur.title, image: cur.images[0] ?? null, bidding: cur.bidding };
    }
    return {
      house: { name: s.house.name, logoUrl: s.house.logoUrl },
      auction: { title: s.auction.title, currency: s.auction.currency },
      mode,
      status: s.status,
      sequence: Number(s.sequence),
      currentLot,
      broadcast: { status: b.status, available: b.available, mode: b.mode, since: b.since },
      serverTime: new Date().toISOString(),
    };
  }

  get leaseTtlSeconds(): number {
    return this.config.live.leaseTtlSeconds;
  }
}
