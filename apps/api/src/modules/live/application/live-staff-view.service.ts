/**
 * Staff snapshot of a live session (clerk studio, auctioneer view, supervisor). Confidential data
 * only with `bidding.confidential`; metrics are measured values or null (never estimated).
 */
import { Inject, Injectable } from "@nestjs/common";
import { hasPermission, type BroadcastFailurePolicy, type LiveWarningDto, type StaffLiveSessionDto } from "@find/contracts";
import { APP_CONFIG, type AppConfig } from "../../../config/app-config.js";
import { PrismaService } from "../../../database/prisma.service.js";
import type { Actor, HouseContext } from "../../identity/guards.js";
import { OutboxDispatcher } from "../../auction-engine/events/outbox.dispatcher.js";
import { RealtimeHub } from "../../auction-engine/events/realtime.hub.js";
import type { Tx } from "../../auction-engine/infrastructure/engine.repository.js";
import { LiveHub } from "../events/live-hub.js";
import { BroadcastService } from "./broadcast.service.js";
import { LiveCommandService } from "./live-commands.service.js";
import { LiveQueries, type SessionInfo } from "./live-queries.service.js";

@Injectable()
export class LiveStaffView {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queries: LiveQueries,
    private readonly commands: LiveCommandService,
    private readonly broadcast: BroadcastService,
    private readonly outbox: OutboxDispatcher,
    private readonly realtime: RealtimeHub,
    private readonly hub: LiveHub,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  you(house: HouseContext, actor: Actor): StaffLiveSessionDto["you"] {
    const r = house.role;
    return {
      userId: actor.userId,
      canOperate: hasPermission(r, "auction.operate"),
      canCorrect: hasPermission(r, "auction.correct"),
      canManage: hasPermission(r, "live.manage"),
      canBroadcast: hasPermission(r, "live.broadcast"),
      canEnterFloorBids: hasPermission(r, "live.floor_bid"),
      canEnterPhoneBids: hasPermission(r, "live.phone_bid"),
      canSeeConfidential: hasPermission(r, "bidding.confidential"),
      canSupervise: hasPermission(r, "live.supervise"),
    };
  }

  async snapshot(s: SessionInfo, house: HouseContext, actor: Actor, clientId: string | null): Promise<StaffLiveSessionDto> {
    const you = this.you(house, actor);
    const [rows, b, room, staffRows, approved] = await Promise.all([
      this.queries.cards(s.id),
      this.queries.broadcastState(s.id),
      this.queries.room(s, false),
      this.prisma.client.$queryRaw<{ user_id: string; name: string; role: StaffLiveSessionDto["staff"][number]["role"] }[]>`
        SELECT st.user_id, u.name, st.role::text AS role FROM live_session_staff st JOIN app_user u ON u.id = st.user_id WHERE st.session_id = ${s.id}::uuid ORDER BY st.role, u.name`,
      this.prisma.client.bidderRegistration.count({ where: { auctionId: s.auctionId, status: "APPROVED" } }),
    ]);
    const now = new Date();
    const lease = await this.commands.leaseDto(this.prisma.client as unknown as Tx, s.id, actor.userId, clientId, now);
    let backlog: number | null = null;
    try {
      const h = (await this.outbox.health()) as unknown as { pending?: number; backlog?: number };
      backlog = Number(h.pending ?? h.backlog ?? 0);
    } catch {
      backlog = null;
    }
    const realtimeConnected = !this.config.engine.realtimeEnabled || (this.realtime.connected && this.hub.connected);
    const queue = this.queries.queueEntries(rows, s.auction.currency);
    const next = rows.find((r) => r.state === "PENDING" && (r.status === "QUEUED" || r.status === "PRE_BIDDING")) ?? null;

    const warnings: LiveWarningDto[] = [];
    const running = s.status === "LIVE" || s.status === "PAUSED";
    if (!realtimeConnected) warnings.push({ code: "REALTIME_DISCONNECTED", severity: "CRITICAL" });
    if (running && !lease.holder) warnings.push({ code: "NO_OPERATOR_IN_CONTROL", severity: "WARNING" });
    if (running && b.available && (b.status === "RECONNECTING" || b.status === "OFFLINE" || b.status === "CONNECTING")) {
      warnings.push({ code: s.broadcastFailurePolicy === "REQUEST_INTERVENTION" ? "BROADCAST_INTERVENTION_REQUIRED" : "BROADCAST_UNAVAILABLE", severity: s.broadcastFailurePolicy === "REQUEST_INTERVENTION" ? "CRITICAL" : "WARNING" });
    }
    if (running && !b.available) warnings.push({ code: "MEDIA_PROVIDER_NOT_CONFIGURED", severity: "INFO" });
    if (backlog !== null && backlog > 100) warnings.push({ code: "EVENT_BACKLOG", severity: "WARNING" });
    if (next && Number(next.phones) > 0) warnings.push({ code: "PHONE_BIDDERS_NEXT_LOT", severity: "INFO" });

    let currentLot: StaffLiveSessionDto["currentLot"] = null;
    if (room.currentLot && s.currentLotId) {
      currentLot = { ...room.currentLot, staff: you.canSeeConfidential ? await this.queries.currentLotStaff(s, s.currentLotId) : null };
      if (currentLot.staff && currentLot.staff.reserveMet === false && room.currentLot.bidding.status === "CLOSING") warnings.push({ code: "RESERVE_NOT_MET", severity: "INFO" });
    }
    return {
      exists: true,
      kind: s.kind,
      status: s.status,
      auction: s.auction,
      sequence: Number(s.sequence),
      stateVersion: Number(s.stateVersion),
      settings: { autoAdvanceSeconds: s.autoAdvanceSeconds, broadcastFailurePolicy: s.broadcastFailurePolicy as BroadcastFailurePolicy, publicBidSources: s.publicBidSources, acceptancePolicy: "AUTOMATIC" },
      lease,
      staff: staffRows.map((r) => ({ userId: r.user_id, name: r.name, role: r.role })),
      currentLot,
      nextLot: next ? this.queries.card(next, s.auction.currency) : null,
      queue,
      progress: room.progress,
      broadcast: { status: b.status, available: b.available, mode: b.mode, since: b.since, roomName: you.canBroadcast ? b.roomName : null, publisher: b.publisher },
      warnings,
      metrics: { mediaViewers: this.broadcast.measuredViewers(s.id), roomSubscribersThisInstance: this.hub.subscriberCount(s.id), approvedBidders: approved, outboxBacklog: backlog, realtimeConnected },
      you,
      serverTime: now.toISOString(),
    };
  }
}
