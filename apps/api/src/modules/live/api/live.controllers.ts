/**
 * HTTP + server-sent-event transport of the live studio. Controllers authenticate, authorise and
 * resolve references; every rule lives in the application layer and, for anything financial, in
 * the Phase 03 engine. Commands use HTTP; realtime is notification-only (snapshot + events recover).
 */
import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, MessageEvent, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, Sse, UseGuards } from "@nestjs/common";
import { ApiExcludeEndpoint, ApiOperation, ApiTags } from "@nestjs/swagger";
import { hasPermission, type BidCommandResultDto, type EligibleBidderDto, type HallDisplayAccessDto, type HallDisplayCreatedDto, type HallDisplayStateDto, type IngressInfoDto, type LiveAuctionListItemDto, type LiveEventsPageDto, type LiveLeaseDto, type LivePaddleDto, type LivePhoneAssignmentDto, type LiveRoomDto, type MediaTokenDto, type PreparationDto, type StaffLiveSessionDto } from "@find/contracts";
import type { Request, Response } from "express";
import { filter, finalize, interval, map, merge, type Observable } from "rxjs";
import { ApiException, forbidden, notFound } from "../../../common/errors.js";
import { AuctionSlugPipe, HouseSlugPipe } from "../../../common/params.js";
import { PrismaService } from "../../../database/prisma.service.js";
import { type Actor, CurrentActor, CurrentHouse, type HouseContext, HouseAccessGuard, RequestId, RequirePermission } from "../../identity/guards.js";
import { RefResolver } from "../../auction-engine/api/engine.controllers.js";
import { BidRateLimiter } from "../../auction-engine/api/rate-limit.js";
import type { CommandResult } from "../../auction-engine/application/command-processor.js";
import { EngineQueries } from "../../auction-engine/application/queries.service.js";
import { RealtimeHub } from "../../auction-engine/events/realtime.hub.js";
import { deriveStatus, LIVE_COMMAND_PERMISSION } from "../domain/live-domain.js";
import { LiveHub } from "../events/live-hub.js";
import { BroadcastService } from "../application/broadcast.service.js";
import { LiveCommandService } from "../application/live-commands.service.js";
import { LiveQueries, type SessionInfo } from "../application/live-queries.service.js";
import { LiveSessionService } from "../application/live-session.service.js";
import { LiveStaffView } from "../application/live-staff-view.service.js";
import { BidderSearchQuery, BroadcastBody, BroadcastReportBody, ControlBody, CreateSessionBody, DisplayBody, EventsQuery, IngressBody, LiveCommandBody, PaddleBody, PhoneBody, PhoneStatusBody, PublisherTokenBody, QueueBody, ReadyBody, RecordingBody, SnapshotQuery, StaffBidBody, StaffBody } from "./dto.js";

const heartbeat = (): Observable<MessageEvent> => interval(15_000).pipe(map(() => ({ type: "heartbeat", data: { serverTime: new Date().toISOString() } })));

function send<R>(res: Response, r: CommandResult<unknown>, body: R, requestId: string | null): R | { error: unknown; result: R } {
  if (r.replayed) res.setHeader("Idempotent-Replayed", "true");
  res.status(r.httpStatus);
  if (r.status === "ACCEPTED") return body;
  return { error: { code: r.code, message: r.code, details: [{ field: "command", issue: r.code }], ...(requestId ? { requestId } : {}) }, result: body };
}

async function eventsPage(prisma: PrismaService, sessionId: string, after: number, limit: number, publicOnly: boolean): Promise<LiveEventsPageDto> {
  const rows = await prisma.client.liveSessionEvent.findMany({
    where: { sessionId, sequence: { gt: BigInt(after) }, ...(publicOnly ? { visibility: "PUBLIC" } : {}) },
    orderBy: { sequence: "asc" },
    take: limit,
    select: { sequence: true, eventType: true, occurredAt: true, payload: true },
  });
  const last = await prisma.client.liveSession.findUnique({ where: { id: sessionId }, select: { sequence: true } });
  return { events: rows.map((r) => ({ sequence: Number(r.sequence), type: r.eventType, occurredAt: r.occurredAt.toISOString(), payload: (r.payload ?? {}) as Record<string, unknown> })), lastSequence: Number(last?.sequence ?? 0n) };
}

/* ======================================================================================== */
/* Public: buyer live room                                                                   */
/* ======================================================================================== */

@ApiTags("live")
@Controller()
export class PublicLiveController {
  constructor(
    private readonly refs: RefResolver,
    private readonly queries: LiveQueries,
    private readonly engineQueries: EngineQueries,
    private readonly broadcast: BroadcastService,
    private readonly realtime: RealtimeHub,
    private readonly hub: LiveHub,
    private readonly prisma: PrismaService,
  ) {}

  /** Only PRODUCTION sessions of publicly visible auctions are reachable (rehearsals never). */
  private async session(h: string, a: string): Promise<{ s: SessionInfo; houseSlug: string; auctionSlug: string }> {
    const ref = await this.refs.auction(h, a);
    const s = await this.queries.sessionByAuction(ref.auctionId);
    if (!s || s.kind !== "PRODUCTION") throw notFound("LiveSession");
    return { s, houseSlug: ref.houseSlug, auctionSlug: ref.auctionSlug };
  }

  @Get("live-auctions")
  @ApiOperation({ summary: "Live auctions currently prepared, running or paused (public, production only)" })
  async list(): Promise<LiveAuctionListItemDto[]> {
    const rows = await this.prisma.client.$queryRaw<{ house_slug: string; house_name: string; auction_slug: string; title: string; prep: "PREPARING" | "READY"; run_state: SessionInfo["runState"]; lot_number: string | null; bstatus: string | null }[]>`
      SELECT h.slug AS house_slug, h.name AS house_name, a.slug AS auction_slug, a.title, s.prep_status::text AS prep, a.run_state::text AS run_state, l.lot_number,
             (SELECT b.status::text FROM broadcast_session b WHERE b.session_id = s.id AND b.status <> 'BROADCAST_ENDED' ORDER BY b.created_at DESC LIMIT 1) AS bstatus
        FROM live_session s JOIN auction a ON a.id = s.auction_id JOIN auction_house h ON h.id = s.house_id LEFT JOIN lot l ON l.id = s.current_lot_id
       WHERE s.kind = 'PRODUCTION' AND a.is_sandbox = false AND a.publication_status = 'PUBLISHED' AND h.publication_status = 'PUBLISHED' AND h.status = 'ACTIVE'
         AND a.run_state IN ('UPCOMING', 'PRE_BIDDING', 'OPEN', 'PAUSED')
       ORDER BY (a.run_state = 'OPEN') DESC, a.starts_at
       LIMIT 50`;
    return rows.map((r) => ({ houseSlug: r.house_slug, houseName: r.house_name, auctionSlug: r.auction_slug, title: r.title, status: deriveStatus(r.prep, r.run_state), currentLotNumber: r.lot_number, broadcastStatus: (r.bstatus ?? "OFFLINE") as LiveAuctionListItemDto["broadcastStatus"] }));
  }

  @Get("houses/:houseSlug/auctions/:auctionSlug/live")
  @ApiOperation({ summary: "Authoritative live room snapshot (engine values; never identities, maximums or reserves)" })
  async room(@Param("houseSlug", HouseSlugPipe) h: string, @Param("auctionSlug", AuctionSlugPipe) a: string): Promise<LiveRoomDto> {
    const { s } = await this.session(h, a);
    return this.queries.room(s, true);
  }

  @Get("houses/:houseSlug/auctions/:auctionSlug/live/events")
  @ApiOperation({ summary: "Public session events after a sequence (gap recovery)" })
  async events(@Param("houseSlug", HouseSlugPipe) h: string, @Param("auctionSlug", AuctionSlugPipe) a: string, @Query() q: EventsQuery): Promise<LiveEventsPageDto> {
    const { s } = await this.session(h, a);
    return eventsPage(this.prisma, s.id, q.after ?? 0, q.limit ?? 200, true);
  }

  @Sse("houses/:houseSlug/auctions/:auctionSlug/live/stream")
  @ApiOperation({ summary: "Server-sent public engine events + public session events of one auction (notification only)" })
  async stream(@Param("houseSlug", HouseSlugPipe) h: string, @Param("auctionSlug", AuctionSlugPipe) a: string): Promise<Observable<MessageEvent>> {
    const { s, houseSlug, auctionSlug } = await this.session(h, a);
    return publicStream(this.realtime, this.hub, this.engineQueries, s, houseSlug, auctionSlug);
  }

  @Post("houses/:houseSlug/auctions/:auctionSlug/live/media-token")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Short-lived subscribe-only media token for the auctioneer video (cannot publish)" })
  async mediaToken(@Param("houseSlug", HouseSlugPipe) h: string, @Param("auctionSlug", AuctionSlugPipe) a: string): Promise<MediaTokenDto> {
    const { s } = await this.session(h, a);
    return this.broadcast.viewerToken(s, "PUBLIC", null);
  }
}

/** Public engine events of the auction + PUBLIC session events, isolated to ONE auction. */
export function publicStream(realtime: RealtimeHub, hub: LiveHub, engineQueries: EngineQueries, s: SessionInfo, houseSlug: string, auctionSlug: string): Observable<MessageEvent> {
  const ref = { houseSlug, auctionSlug };
  const engine = realtime.events$.pipe(
    filter((e) => e.auctionId === s.auctionId && e.visibility === "PUBLIC" && e.publicSequence !== null),
    map((e) => ({ id: e.id, type: "auction-event", data: engineQueries.toPublicEvent(ref, e.lotNumber, { event_type: e.type, public_sequence: e.publicSequence!, state_version: e.stateVersion, occurred_at: e.occurredAt, public_payload: e.publicPayload }) })),
  );
  const live = hub.events$.pipe(
    filter((e) => e.sessionId === s.id && e.visibility === "PUBLIC"),
    map((e) => ({ id: e.id, type: "live-event", data: { sequence: Number(e.sequence), type: e.type, occurredAt: e.occurredAt.toISOString(), payload: e.payload } })),
  );
  hub.subscribed(s.id, 1);
  return merge(engine, live, heartbeat()).pipe(finalize(() => hub.subscribed(s.id, -1)));
}

/* ======================================================================================== */
/* Staff: clerk studio, auctioneer view, broadcast studio                                    */
/* ======================================================================================== */

@ApiTags("live")
@Controller("manage/houses/:houseSlug/auctions/:auctionSlug/live")
@UseGuards(HouseAccessGuard)
export class ManageLiveController {
  constructor(
    private readonly sessions: LiveSessionService,
    private readonly commands: LiveCommandService,
    private readonly staffView: LiveStaffView,
    private readonly queries: LiveQueries,
    private readonly broadcast: BroadcastService,
    private readonly engineQueries: EngineQueries,
    private readonly realtime: RealtimeHub,
    private readonly hub: LiveHub,
    private readonly limiter: BidRateLimiter,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  @RequirePermission("live.view")
  @ApiOperation({ summary: "Staff snapshot of the live session (confidential values only with bidding.confidential)" })
  async snapshot(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Query() q: SnapshotQuery): Promise<StaffLiveSessionDto> {
    const auction = await this.sessions.houseAuction(house, a);
    const s = await this.queries.sessionByAuction(auction.id);
    if (!s) {
      return {
        exists: false,
        kind: null,
        status: "PREPARING",
        auction: { slug: auction.slug, title: auction.title, currency: auction.currency, timezone: "UTC", isSandbox: auction.isSandbox, isExternalHistorical: auction.isExternalHistorical },
        sequence: 0,
        stateVersion: 0,
        settings: { autoAdvanceSeconds: null, broadcastFailurePolicy: "CONTINUE_WITH_WARNING", publicBidSources: true, acceptancePolicy: "AUTOMATIC" },
        lease: { holder: null, heldByYou: false, expiresAt: null, version: 0, ttlSeconds: this.queries.leaseTtlSeconds },
        staff: [],
        currentLot: null,
        nextLot: null,
        queue: [],
        progress: { total: 0, completed: 0, sold: 0, unsold: 0, withdrawn: 0, remaining: 0, currentPosition: null },
        broadcast: { status: "OFFLINE", available: this.broadcast.media.available, mode: null, since: null, roomName: null, publisher: null },
        warnings: [],
        metrics: { mediaViewers: null, roomSubscribersThisInstance: 0, approvedBidders: 0, outboxBacklog: null, realtimeConnected: this.realtime.connected },
        you: this.staffView.you(house, actor),
        serverTime: new Date().toISOString(),
      };
    }
    return this.staffView.snapshot(s, house, actor, q.clientId ?? null);
  }

  @Post()
  @RequirePermission("live.manage")
  @ApiOperation({ summary: "Create the live session of a LIVE-format auction (idempotent; historical auctions refused)" })
  async create(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: CreateSessionBody): Promise<StaffLiveSessionDto> {
    const s = await this.sessions.create(house, actor, a, body);
    return this.staffView.snapshot(s, house, actor, null);
  }

  @Patch("settings")
  @RequirePermission("live.manage")
  async settings(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: CreateSessionBody): Promise<{ ok: true }> {
    await this.sessions.updateSettings(await this.sessions.session(house, a), actor, body);
    return { ok: true };
  }

  @Post("rehearsal")
  @RequirePermission("live.manage")
  @ApiOperation({ summary: "Create a private rehearsal (sandbox copy; never public, never real results)" })
  rehearsal(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string): Promise<{ auctionSlug: string }> {
    return this.sessions.createRehearsal(house, actor, a);
  }

  @Get("preparation")
  @RequirePermission("live.view")
  @ApiOperation({ summary: "Preparation checklist (blocking errors vs warnings)" })
  async preparation(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) a: string): Promise<PreparationDto> {
    return this.sessions.preparation(await this.sessions.session(house, a));
  }

  @Post("ready")
  @RequirePermission("live.manage")
  @HttpCode(HttpStatus.OK)
  async ready(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: ReadyBody): Promise<PreparationDto> {
    return this.sessions.markReady(await this.sessions.session(house, a), actor, body.ready);
  }

  @Post("staff")
  @RequirePermission("live.manage")
  @HttpCode(HttpStatus.OK)
  async staff(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: StaffBody): Promise<{ ok: true }> {
    await this.sessions.assignStaff(await this.sessions.session(house, a), house, actor, body.userId, body.role, Boolean(body.remove));
    return { ok: true };
  }

  @Get("room")
  @RequirePermission("live.view")
  @ApiOperation({ summary: "Buyer-room preview for staff (public view of the session, including rehearsals)" })
  async room(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) a: string): Promise<LiveRoomDto> {
    return this.queries.room(await this.sessions.session(house, a), true);
  }

  @Post("commands")
  @RequirePermission("live.view")
  @ApiOperation({ summary: "Operator command (START, PAUSE, RESUME, END, OPEN_LOT, GOING_ONCE, GOING_TWICE, SELL, PASS, WITHDRAW, REOPEN) — one engine command each; requires operator control" })
  async command(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: LiveCommandBody, @RequestId() rid: string | null, @Res({ passthrough: true }) res: Response) {
    if (!hasPermission(house.role, LIVE_COMMAND_PERMISSION[body.command])) throw forbidden();
    const s = await this.sessions.session(house, a);
    const { result, body: dto } = await this.commands.command(s, house, actor, body, rid);
    return send(res, result, dto, rid);
  }

  @Post("floor-bids")
  @RequirePermission("live.floor_bid")
  @ApiOperation({ summary: "Floor bid for a registered paddle (approved bidder); operator control required" })
  async floorBid(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: StaffBidBody, @RequestId() rid: string | null, @Res({ passthrough: true }) res: Response) {
    this.limiter.consume(actor.userId);
    const s = await this.sessions.session(house, a);
    const r = await this.commands.staffBid(s, house, actor, body, "FLOOR", rid);
    return send<BidCommandResultDto>(res, r, r.response, rid);
  }

  @Post("phone-bids")
  @RequirePermission("live.phone_bid")
  @ApiOperation({ summary: "Telephone bid for an assigned, approved bidder (by its representative)" })
  async phoneBid(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: StaffBidBody, @RequestId() rid: string | null, @Res({ passthrough: true }) res: Response) {
    this.limiter.consume(actor.userId);
    const s = await this.sessions.session(house, a);
    const r = await this.commands.staffBid(s, house, actor, body, "TELEPHONE", rid);
    return send<BidCommandResultDto>(res, r, r.response, rid);
  }

  @Post("queue")
  @RequirePermission("auction.operate")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Move / skip / restore a pending lot in the execution queue (catalogue numbers unchanged)" })
  async queue(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: QueueBody): Promise<{ ok: true }> {
    await this.commands.queue(await this.sessions.session(house, a), actor, body);
    return { ok: true };
  }

  @Post("control")
  @RequirePermission("auction.operate")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Operator control lease: ACQUIRE, RENEW, RELEASE, TRANSFER, TAKEOVER (supervisor)" })
  async control(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: ControlBody): Promise<LiveLeaseDto> {
    return this.commands.control(await this.sessions.session(house, a), house, actor, body);
  }

  @Get("events")
  @RequirePermission("live.view")
  async events(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) a: string, @Query() q: EventsQuery): Promise<LiveEventsPageDto> {
    const s = await this.sessions.session(house, a);
    return eventsPage(this.prisma, s.id, q.after ?? 0, q.limit ?? 200, false);
  }

  @Sse("stream")
  @RequirePermission("live.view")
  @ApiOperation({ summary: "Staff stream: all engine events (confidential payloads only with bidding.confidential) + all session events" })
  async stream(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) a: string): Promise<Observable<MessageEvent>> {
    const s = await this.sessions.session(house, a);
    const confidential = hasPermission(house.role, "bidding.confidential");
    const engine = this.realtime.events$.pipe(
      filter((e) => e.auctionId === s.auctionId && e.houseId === house.id),
      map((e) => ({ type: "staff-event", data: { type: e.type, lotNumber: e.lotNumber, sequence: Number(e.sequence), publicSequence: e.publicSequence === null ? null : Number(e.publicSequence), visibility: e.visibility, stateVersion: Number(e.stateVersion), occurredAt: e.occurredAt.toISOString(), payload: confidential ? { ...(e.publicPayload ?? {}), private: e.privatePayload } : (e.publicPayload ?? {}) } })),
    );
    const live = this.hub.events$.pipe(
      filter((e) => e.sessionId === s.id && e.houseId === house.id),
      map((e) => ({ type: "live-event", data: { sequence: Number(e.sequence), type: e.type, visibility: e.visibility, occurredAt: e.occurredAt.toISOString(), payload: e.payload } })),
    );
    return merge(engine, live, heartbeat());
  }

  /* ---------------- bidders, paddles, telephone ---------------- */

  @Get("bidders")
  @RequirePermission("live.view")
  async bidders(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) a: string, @Query() q: BidderSearchQuery): Promise<EligibleBidderDto[]> {
    return this.sessions.searchBidders(await this.sessions.session(house, a), q.q);
  }

  @Get("paddles")
  @RequirePermission("live.view")
  async paddles(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) a: string): Promise<LivePaddleDto[]> {
    return this.sessions.paddles(await this.sessions.session(house, a));
  }

  @Post("paddles")
  @RequirePermission("live.manage")
  async addPaddle(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: PaddleBody): Promise<LivePaddleDto> {
    return this.sessions.registerPaddle(await this.sessions.session(house, a), actor, body);
  }

  @Delete("paddles/:id")
  @RequirePermission("live.manage")
  @HttpCode(HttpStatus.NO_CONTENT)
  async revokePaddle(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Param("id", ParseUUIDPipe) id: string): Promise<void> {
    await this.sessions.revokePaddle(await this.sessions.session(house, a), actor, id);
  }

  @Get("phones")
  @RequirePermission("live.view")
  async phones(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) a: string): Promise<LivePhoneAssignmentDto[]> {
    return this.queries.phoneAssignments((await this.sessions.session(house, a)).id, null);
  }

  @Post("phones")
  @RequirePermission("live.manage")
  async addPhones(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: PhoneBody): Promise<LivePhoneAssignmentDto[]> {
    const s = await this.sessions.session(house, a);
    await this.sessions.createPhoneAssignments(s, house, actor, body);
    return this.queries.phoneAssignments(s.id, null);
  }

  @Patch("phones/:id")
  @RequirePermission("live.phone_bid")
  async phoneStatus(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Param("id", ParseUUIDPipe) id: string, @Body() body: PhoneStatusBody): Promise<{ ok: true }> {
    await this.sessions.setPhoneStatus(await this.sessions.session(house, a), actor, id, body.status);
    return { ok: true };
  }

  /* ---------------- hall displays ---------------- */

  @Get("displays")
  @RequirePermission("live.view")
  async displays(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) a: string): Promise<HallDisplayAccessDto[]> {
    return this.sessions.displays(await this.sessions.session(house, a));
  }

  @Post("displays")
  @RequirePermission("live.manage")
  @ApiOperation({ summary: "Create revocable display-only access for a hall screen (secret returned once)" })
  async addDisplay(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: DisplayBody, @Res({ passthrough: true }) res: Response): Promise<HallDisplayCreatedDto> {
    res.setHeader("Cache-Control", "no-store");
    return this.sessions.createDisplay(await this.sessions.session(house, a), actor, body.label, body.mode, body.ttlHours ?? 12);
  }

  @Delete("displays/:id")
  @RequirePermission("live.manage")
  @HttpCode(HttpStatus.NO_CONTENT)
  async revokeDisplay(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Param("id", ParseUUIDPipe) id: string): Promise<void> {
    await this.sessions.revokeDisplay(await this.sessions.session(house, a), actor, id);
  }

  /* ---------------- broadcast ---------------- */

  @Post("broadcast")
  @RequirePermission("live.broadcast")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Broadcast lifecycle: START (room), PAUSE, RESUME, STOP (independent of the auction state)" })
  async broadcastLifecycle(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: BroadcastBody): Promise<{ ok: true }> {
    await this.broadcast.lifecycle(await this.sessions.session(house, a), actor, body.action);
    return { ok: true };
  }

  @Post("broadcast/publisher-token")
  @RequirePermission("live.broadcast")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Publisher token (camera + microphone only); one publisher at a time" })
  async publisherToken(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: PublisherTokenBody, @Res({ passthrough: true }) res: Response): Promise<MediaTokenDto> {
    res.setHeader("Cache-Control", "no-store");
    return this.broadcast.publisherToken(await this.sessions.session(house, a), actor, Boolean(body.takeover));
  }

  @Post("broadcast/viewer-token")
  @RequirePermission("live.view")
  @HttpCode(HttpStatus.OK)
  async staffViewerToken(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string): Promise<MediaTokenDto> {
    return this.broadcast.viewerToken(await this.sessions.session(house, a), "STAFF", actor.userId);
  }

  @Post("broadcast/report")
  @RequirePermission("live.broadcast")
  @HttpCode(HttpStatus.OK)
  async report(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: BroadcastReportBody): Promise<{ ok: true }> {
    await this.broadcast.report(await this.sessions.session(house, a), actor, body.status);
    return { ok: true };
  }

  @Get("broadcast/ingress")
  @RequirePermission("live.ingress")
  @ApiOperation({ summary: "OBS ingress credentials (secret; authorised staff only, never cached)" })
  async getIngress(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) a: string, @Res({ passthrough: true }) res: Response): Promise<IngressInfoDto | null> {
    res.setHeader("Cache-Control", "no-store");
    return this.broadcast.getIngress(await this.sessions.session(house, a));
  }

  @Post("broadcast/ingress")
  @RequirePermission("live.ingress")
  @ApiOperation({ summary: "Create or rotate the OBS ingress (RTMP/WHIP); switching from browser needs confirmSwitch" })
  async createIngress(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: IngressBody, @Res({ passthrough: true }) res: Response): Promise<IngressInfoDto> {
    res.setHeader("Cache-Control", "no-store");
    return this.broadcast.createIngress(await this.sessions.session(house, a), actor, body.inputType, Boolean(body.confirmSwitch));
  }

  @Delete("broadcast/ingress")
  @RequirePermission("live.ingress")
  @HttpCode(HttpStatus.NO_CONTENT)
  async revokeIngress(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string): Promise<void> {
    await this.broadcast.revokeIngress(await this.sessions.session(house, a), actor);
  }

  @Post("broadcast/recording")
  @RequirePermission("live.manage")
  @HttpCode(HttpStatus.OK)
  async recording(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: RecordingBody): Promise<{ status: string }> {
    return this.broadcast.recording(await this.sessions.session(house, a), actor, body.action);
  }
}

/* ======================================================================================== */
/* Hall display (display-only secret) and provider webhooks                                  */
/* ======================================================================================== */

@ApiTags("live")
@Controller("live")
export class HallDisplayController {
  constructor(
    private readonly sessions: LiveSessionService,
    private readonly queries: LiveQueries,
    private readonly broadcast: BroadcastService,
    private readonly engineQueries: EngineQueries,
    private readonly realtime: RealtimeHub,
    private readonly hub: LiveHub,
  ) {}

  @Get("display/state")
  @ApiOperation({ summary: "Hall display state (header X-Display-Token); display-only, no identities or confidential values" })
  async state(@Headers("x-display-token") token: string | undefined): Promise<HallDisplayStateDto> {
    const d = await this.sessions.resolveDisplay(token);
    return this.queries.hall(d.session, d.mode);
  }

  @Sse("display/stream")
  async stream(@Headers("x-display-token") token: string | undefined): Promise<Observable<MessageEvent>> {
    const d = await this.sessions.resolveDisplay(token);
    return publicStream(this.realtime, this.hub, this.engineQueries, d.session, d.session.house.slug, d.session.auction.slug);
  }

  @Post("display/media-token")
  @HttpCode(HttpStatus.OK)
  async mediaToken(@Headers("x-display-token") token: string | undefined): Promise<MediaTokenDto> {
    const d = await this.sessions.resolveDisplay(token);
    if (d.mode !== "VIDEO") throw forbidden("DISPLAY_MODE_HAS_NO_VIDEO");
    return this.broadcast.viewerToken(d.session, "DISPLAY", null);
  }

  @Post("webhooks/livekit")
  @HttpCode(HttpStatus.OK)
  @ApiExcludeEndpoint()
  async webhook(@Req() req: Request, @Headers("authorization") auth: string | undefined): Promise<{ ok: true }> {
    const raw = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
    const ok = await this.broadcast.webhook(raw, auth);
    if (!ok) throw new ApiException(HttpStatus.UNAUTHORIZED, "UNAUTHENTICATED", "INVALID_WEBHOOK_SIGNATURE");
    return { ok: true };
  }
}
