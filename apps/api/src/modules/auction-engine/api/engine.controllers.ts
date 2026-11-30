/**
 * HTTP transport of the auction engine. Controllers only authenticate, authorise, resolve public
 * references (slugs, lot numbers) to internal ids and map results to HTTP; all rules live in the
 * domain/application layers. The bidder identity is ALWAYS the server-side session.
 */
import { Body, Controller, Get, HttpStatus, Injectable, MessageEvent, Param, Post, Put, Query, Req, Res, Sse, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { hasPermission, type AuctionBiddingSnapshotDto, type BidCommandResultDto, type CommandLookupDto, type EngineCommandResultDto, type IncrementScheduleDto, type ManageAuctionEngineDto, type MyInstructionDto, type MyLotStatusDto, type MyParticipationDto, type PublicBiddingRulesDto, type PublicBidDto, type PublicEventsPageDto, type BiddingRulesDto, type StaffAuctionEventDto, type AwardDto, type LotBiddingSnapshotDto } from "@find/contracts";
import type { Response } from "express";
import { filter, interval, map, merge, type Observable } from "rxjs";
import { ApiException, forbidden, notFound } from "../../../common/errors.js";
import { AuctionSlugPipe, HouseSlugPipe, LotNumberPipe } from "../../../common/params.js";
import { PrismaService } from "../../../database/prisma.service.js";
import { publicLotWhere } from "../../catalog/visibility.js";
import { type Actor, AuthGuard, type AuthedRequest, CurrentActor, CurrentHouse, type HouseContext, HouseAccessGuard, RequestId, RequirePermission, SessionResolver, SuperAdminGuard } from "../../identity/guards.js";
import type { CommandResult } from "../application/command-processor.js";
import { AuctionEngineService } from "../application/engine.service.js";
import { EngineMetrics } from "../application/metrics.js";
import { EngineQueries } from "../application/queries.service.js";
import { RulesService } from "../application/rules.service.js";
import { AUCTION_COMMAND_PERMISSION, LOT_COMMAND_PERMISSION, type LotState } from "../domain/state-machine.js";
import { OutboxDispatcher } from "../events/outbox.dispatcher.js";
import { affectedBidders, RealtimeHub } from "../events/realtime.hub.js";
import { AfterQuery, AuctionCommandBody, CancelMaxBidBody, CorrectionBody, LotCommandBody, PlaceBidBody, RulesBody, ScheduleBody, SetMaxBidBody, StaffEventsQuery } from "./dto.js";
import { BidRateLimiter } from "./rate-limit.js";

interface PublicAuctionRef {
  houseId: string;
  houseSlug: string;
  auctionId: string;
  auctionSlug: string;
  currency: string;
  format: "LIVE" | "TIMED";
  publicationStatus: string;
  isExternalHistorical: boolean;
}

/** Resolves public references with the single public-visibility definition. */
@Injectable()
export class RefResolver {
  constructor(private readonly prisma: PrismaService) {}

  async auction(houseSlug: string, auctionSlug: string): Promise<PublicAuctionRef> {
    const a = await this.prisma.client.auction.findFirst({
      where: { slug: auctionSlug, publicationStatus: "PUBLISHED", isSandbox: false, house: { slug: houseSlug, publicationStatus: "PUBLISHED", status: "ACTIVE", NOT: { isExternalHistorical: true, rightsStatus: { not: "AUTHORIZED" } } } },
      select: { id: true, slug: true, currency: true, format: true, publicationStatus: true, isExternalHistorical: true, house: { select: { id: true, slug: true } } },
    });
    if (!a) throw notFound("Auction");
    return { houseId: a.house.id, houseSlug: a.house.slug, auctionId: a.id, auctionSlug: a.slug, currency: a.currency, format: a.format, publicationStatus: a.publicationStatus, isExternalHistorical: a.isExternalHistorical };
  }

  async lot(houseSlug: string, auctionSlug: string, lotNumber: string): Promise<PublicAuctionRef & { lotId: string; lotNumber: string }> {
    const a = await this.auction(houseSlug, auctionSlug);
    const l = await this.prisma.client.lot.findFirst({ where: { AND: [publicLotWhere, { auctionId: a.auctionId, lotNumber }] }, select: { id: true, lotNumber: true } });
    if (!l) throw notFound("Lot");
    return { ...a, lotId: l.id, lotNumber: l.lotNumber };
  }

  async houseAuction(house: HouseContext, auctionSlug: string): Promise<{ houseId: string; auctionId: string; slug: string; isExternalHistorical: boolean; currency: string }> {
    const a = await this.prisma.client.auction.findFirst({ where: { houseId: house.id, slug: auctionSlug }, select: { id: true, slug: true, isExternalHistorical: true, currency: true } });
    if (!a) throw notFound("Auction");
    return { houseId: house.id, auctionId: a.id, slug: a.slug, isExternalHistorical: a.isExternalHistorical, currency: a.currency };
  }

  async houseLot(house: HouseContext, auctionSlug: string, lotNumber: string): Promise<{ houseId: string; auctionId: string; lotId: string; isExternalHistorical: boolean }> {
    const a = await this.houseAuction(house, auctionSlug);
    const l = await this.prisma.client.lot.findFirst({ where: { auctionId: a.auctionId, houseId: house.id, lotNumber }, select: { id: true } });
    if (!l) throw notFound("Lot");
    return { houseId: house.id, auctionId: a.auctionId, lotId: l.id, isExternalHistorical: a.isExternalHistorical };
  }
}

/** Historical imported auctions are refused before any command is recorded. */
function assertNotHistorical(ref: { isExternalHistorical: boolean }): void {
  if (ref.isExternalHistorical) throw new ApiException(HttpStatus.CONFLICT, "HISTORICAL_AUCTION_NOT_BIDDABLE", "HISTORICAL_AUCTION_NOT_BIDDABLE");
}

/**
 * Package 04: once a live session exists for an auction, its execution is operated only through the
 * live studio (session lock + operator control lease); the raw engine operator endpoints refuse, so
 * two operating paths can never race. Corrections stay available here (they take the engine locks).
 */
async function assertNoLiveSession(prisma: PrismaService, auctionId: string): Promise<void> {
  const s = await prisma.client.liveSession.findUnique({ where: { auctionId }, select: { id: true } });
  if (s) throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "USE_LIVE_STUDIO", [{ field: "auction", issue: "USE_LIVE_STUDIO" }]);
}

/** Accepted → 200 body; business rejection → error envelope (stable code) + the committed result. */
function send<R>(res: Response, r: CommandResult<R>, requestId: string | null): R | { error: unknown; result: R } {
  if (r.replayed) res.setHeader("Idempotent-Replayed", "true");
  res.status(r.httpStatus);
  if (r.status === "ACCEPTED") return r.response;
  return { error: { code: r.code, message: r.code, details: [{ field: "command", issue: r.code }], ...(requestId ? { requestId } : {}) }, result: r.response };
}

const heartbeat = (): Observable<MessageEvent> => interval(15_000).pipe(map(() => ({ type: "heartbeat", data: { serverTime: new Date().toISOString() } })));

/* ======================================================================================== */
/* Public                                                                                    */
/* ======================================================================================== */

@ApiTags("bidding")
@Controller("houses/:houseSlug/auctions/:auctionSlug")
export class PublicBiddingController {
  constructor(
    private readonly refs: RefResolver,
    private readonly queries: EngineQueries,
    private readonly rules: RulesService,
    private readonly sessions: SessionResolver,
    private readonly hub: RealtimeHub,
    private readonly prisma: PrismaService,
  ) {}

  @Get("bidding")
  @ApiOperation({ summary: "Authoritative bidding snapshot of an auction and all its public lots" })
  async snapshot(@Param("houseSlug", HouseSlugPipe) h: string, @Param("auctionSlug", AuctionSlugPipe) a: string): Promise<AuctionBiddingSnapshotDto> {
    const ref = await this.refs.auction(h, a);
    return this.queries.auctionSnapshot(ref);
  }

  @Get("bidding-rules")
  @ApiOperation({ summary: "Public bidding rules (increments, allowed bid types, tie policy); never limits or reserves" })
  async publicRules(@Param("houseSlug", HouseSlugPipe) h: string, @Param("auctionSlug", AuctionSlugPipe) a: string): Promise<PublicBiddingRulesDto | null> {
    const ref = await this.refs.auction(h, a);
    const info = await this.queries.execInfo(this.prisma.client, ref.auctionId);
    return info.rules ? this.rules.publicDto(info.rules) : null;
  }

  @Get("events")
  @ApiOperation({ summary: "Public auction-level events after a sequence (reconnect recovery)" })
  async auctionEvents(@Param("houseSlug", HouseSlugPipe) h: string, @Param("auctionSlug", AuctionSlugPipe) a: string, @Query() q: AfterQuery): Promise<PublicEventsPageDto> {
    const ref = await this.refs.auction(h, a);
    return this.queries.publicEvents(ref, null, q.after ?? 0, Math.min(q.limit ?? 100, 500));
  }

  @Get("lots/:lotNumber/bidding")
  @ApiOperation({ summary: "Current lot bidding state: price, next minimum bid, status, public reserve indicator" })
  async lotSnapshot(@Param("houseSlug", HouseSlugPipe) h: string, @Param("auctionSlug", AuctionSlugPipe) a: string, @Param("lotNumber", LotNumberPipe) n: string): Promise<LotBiddingSnapshotDto> {
    const ref = await this.refs.lot(h, a, n);
    return this.queries.lotSnapshot(this.prisma.client, ref.auctionId, ref.lotId);
  }

  @Get("lots/:lotNumber/bids")
  @ApiOperation({ summary: "Public bid history (amount, time, type; never bidder identities or maximums)" })
  async history(@Param("houseSlug", HouseSlugPipe) h: string, @Param("auctionSlug", AuctionSlugPipe) a: string, @Param("lotNumber", LotNumberPipe) n: string, @Req() req: AuthedRequest): Promise<PublicBidDto[]> {
    const ref = await this.refs.lot(h, a, n);
    const actor = await this.sessions.resolve(req);
    return this.queries.bidHistory(ref.lotId, actor?.userId ?? null);
  }

  @Get("lots/:lotNumber/events")
  @ApiOperation({ summary: "Public lot events after a sequence (gap fill / reconnect)" })
  async lotEvents(@Param("houseSlug", HouseSlugPipe) h: string, @Param("auctionSlug", AuctionSlugPipe) a: string, @Param("lotNumber", LotNumberPipe) n: string, @Query() q: AfterQuery): Promise<PublicEventsPageDto> {
    const ref = await this.refs.lot(h, a, n);
    return this.queries.publicEvents(ref, { lotId: ref.lotId, lotNumber: ref.lotNumber }, q.after ?? 0, Math.min(q.limit ?? 100, 500));
  }

  @Sse("stream")
  @ApiOperation({ summary: "Server-sent public events of the auction (notification only; recover with snapshot + events)" })
  async stream(@Param("houseSlug", HouseSlugPipe) h: string, @Param("auctionSlug", AuctionSlugPipe) a: string): Promise<Observable<MessageEvent>> {
    const ref = await this.refs.auction(h, a);
    const events = this.hub.events$.pipe(
      filter((e) => e.auctionId === ref.auctionId && e.visibility === "PUBLIC" && e.publicSequence !== null),
      map((e) => {
        const dto = this.queries.toPublicEvent(ref, e.lotNumber, { event_type: e.type, public_sequence: e.publicSequence!, state_version: e.stateVersion, occurred_at: e.occurredAt, public_payload: e.publicPayload });
        return { id: dto.eventId, type: "auction-event", data: dto };
      }),
    );
    return merge(events, heartbeat());
  }
}

/* ======================================================================================== */
/* Bidder (authenticated owner)                                                              */
/* ======================================================================================== */

@ApiTags("bidding")
@Controller("houses/:houseSlug/auctions/:auctionSlug")
@UseGuards(AuthGuard)
export class BidderController {
  constructor(
    private readonly refs: RefResolver,
    private readonly engine: AuctionEngineService,
    private readonly queries: EngineQueries,
    private readonly limiter: BidRateLimiter,
    private readonly hub: RealtimeHub,
    private readonly prisma: PrismaService,
  ) {}

  @Post("lots/:lotNumber/bids")
  @ApiOperation({ summary: "Submit a direct bid (or an advance bid before the lot opens). Idempotent by idempotencyKey." })
  async bid(@Param("houseSlug", HouseSlugPipe) h: string, @Param("auctionSlug", AuctionSlugPipe) a: string, @Param("lotNumber", LotNumberPipe) n: string, @Body() body: PlaceBidBody, @CurrentActor() actor: Actor, @RequestId() rid: string | null, @Res({ passthrough: true }) res: Response) {
    this.limiter.consume(actor.userId);
    const ref = await this.refs.lot(h, a, n);
    assertNotHistorical(ref);
    return send(res, await this.engine.placeBid(ref, actor.userId, body, rid), rid);
  }

  @Put("lots/:lotNumber/max-bid")
  @ApiOperation({ summary: "Create, raise (or, where allowed, lower) a private maximum bid. The maximum is never public." })
  async max(@Param("houseSlug", HouseSlugPipe) h: string, @Param("auctionSlug", AuctionSlugPipe) a: string, @Param("lotNumber", LotNumberPipe) n: string, @Body() body: SetMaxBidBody, @CurrentActor() actor: Actor, @RequestId() rid: string | null, @Res({ passthrough: true }) res: Response) {
    this.limiter.consume(actor.userId);
    const ref = await this.refs.lot(h, a, n);
    assertNotHistorical(ref);
    return send(res, await this.engine.setMaxBid(ref, actor.userId, body, rid), rid);
  }

  @Post("lots/:lotNumber/max-bid/cancel")
  @ApiOperation({ summary: "Cancel the caller's maximum bid where the rules permit" })
  async cancel(@Param("houseSlug", HouseSlugPipe) h: string, @Param("auctionSlug", AuctionSlugPipe) a: string, @Param("lotNumber", LotNumberPipe) n: string, @Body() body: CancelMaxBidBody, @CurrentActor() actor: Actor, @RequestId() rid: string | null, @Res({ passthrough: true }) res: Response) {
    this.limiter.consume(actor.userId);
    const ref = await this.refs.lot(h, a, n);
    assertNotHistorical(ref);
    return send(res, await this.engine.cancelMaxBid(ref, actor.userId, body, rid), rid);
  }

  @Get("lots/:lotNumber/me")
  @ApiOperation({ summary: "The caller's status on a lot (leading/outbid, own maximum)" })
  async myLot(@Param("houseSlug", HouseSlugPipe) h: string, @Param("auctionSlug", AuctionSlugPipe) a: string, @Param("lotNumber", LotNumberPipe) n: string, @CurrentActor() actor: Actor): Promise<MyLotStatusDto> {
    const ref = await this.refs.lot(h, a, n);
    const row = await this.prisma.client.$queryRaw<{ status: LotState; leader: string | null }[]>`
      SELECT l.status::text AS status, s.leader_bidder_id AS leader FROM lot l LEFT JOIN lot_bidding_state s ON s.lot_id = l.id WHERE l.id = ${ref.lotId}::uuid`;
    return this.queries.myLotStatus(this.prisma.client, { lotId: ref.lotId, lotNumber: ref.lotNumber, status: row[0]!.status, leaderBidderId: row[0]!.leader, currency: ref.currency }, actor.userId);
  }

  @Get("me")
  @ApiOperation({ summary: "The caller's participation: approval, limits, exposure and lots" })
  async participation(@Param("houseSlug", HouseSlugPipe) h: string, @Param("auctionSlug", AuctionSlugPipe) a: string, @CurrentActor() actor: Actor): Promise<MyParticipationDto> {
    const ref = await this.refs.auction(h, a);
    return this.queries.myParticipation(ref, actor.userId);
  }

  @Get("commands/:key")
  @ApiOperation({ summary: "Committed outcome of an earlier command by idempotency key (recovery after a lost response)" })
  async lookup(@Param("houseSlug", HouseSlugPipe) h: string, @Param("auctionSlug", AuctionSlugPipe) a: string, @Param("key") key: string, @CurrentActor() actor: Actor): Promise<CommandLookupDto> {
    if (!/^[A-Za-z0-9._:-]{8,100}$/.test(key)) throw notFound("Command");
    const ref = await this.refs.auction(h, a);
    const result: BidCommandResultDto | null = await this.engine.lookupCommand(ref.auctionId, actor.userId, key);
    return { found: result !== null, result };
  }

  @Sse("me/stream")
  @ApiOperation({ summary: "Private notifications for the caller (status changed on a lot); fetch /me for details" })
  async myStream(@Param("houseSlug", HouseSlugPipe) h: string, @Param("auctionSlug", AuctionSlugPipe) a: string, @CurrentActor() actor: Actor): Promise<Observable<MessageEvent>> {
    const ref = await this.refs.auction(h, a);
    const events = this.hub.events$.pipe(
      filter((e) => e.auctionId === ref.auctionId && e.lotNumber !== null && affectedBidders(e).includes(actor.userId)),
      map((e) => ({ type: "bidder-status", data: { lotNumber: e.lotNumber, sequence: Number(e.publicSequence ?? 0n), stateVersion: Number(e.stateVersion) } })),
    );
    return merge(events, heartbeat());
  }
}

@ApiTags("bidding")
@Controller("me/bidding")
@UseGuards(AuthGuard)
export class MyBiddingController {
  constructor(private readonly queries: EngineQueries) {}

  @Get("instructions")
  @ApiOperation({ summary: "The caller's maximum-bid and absentee instructions (own maximums only)" })
  instructions(@CurrentActor() actor: Actor): Promise<MyInstructionDto[]> {
    return this.queries.myInstructions(actor.userId);
  }
}

/* ======================================================================================== */
/* Staff                                                                                     */
/* ======================================================================================== */

@ApiTags("workspace")
@Controller("manage/houses/:houseSlug")
@UseGuards(HouseAccessGuard)
export class ManageEngineController {
  constructor(
    private readonly refs: RefResolver,
    private readonly engine: AuctionEngineService,
    private readonly queries: EngineQueries,
    private readonly rules: RulesService,
    private readonly hub: RealtimeHub,
    private readonly prisma: PrismaService,
  ) {}

  private confidential(house: HouseContext): boolean {
    return hasPermission(house.role, "bidding.confidential");
  }

  @Get("increment-schedules")
  @RequirePermission("catalog.view")
  schedules(@CurrentHouse() house: HouseContext): Promise<IncrementScheduleDto[]> {
    return this.rules.listSchedules(house);
  }

  @Post("increment-schedules")
  @RequirePermission("auction.rules")
  @ApiOperation({ summary: "Create a reusable, immutable increment schedule" })
  createSchedule(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Body() body: ScheduleBody, @RequestId() rid: string | null): Promise<IncrementScheduleDto> {
    return this.rules.createHouseSchedule(house, actor, body.name, body.bands, rid);
  }

  @Get("auctions/:auctionSlug/bidding-rules")
  @RequirePermission("catalog.view")
  async getRules(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) a: string): Promise<BiddingRulesDto | null> {
    const ref = await this.refs.houseAuction(house, a);
    const exec = await this.prisma.client.auctionExecution.findUnique({ where: { auctionId: ref.auctionId }, select: { ruleVersionId: true } });
    return exec ? this.rules.staffDto(exec.ruleVersionId) : null;
  }

  @Put("auctions/:auctionSlug/bidding-rules")
  @RequirePermission("auction.rules")
  @ApiOperation({ summary: "Create a new version of the bidding rules (prohibited changes after bidding started are refused)" })
  async putRules(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: RulesBody, @RequestId() rid: string | null): Promise<BiddingRulesDto> {
    const ref = await this.refs.houseAuction(house, a);
    assertNotHistorical(ref);
    return this.rules.putRules(house, actor, ref.auctionId, body, rid);
  }

  @Get("auctions/:auctionSlug/engine")
  @RequirePermission("catalog.view")
  @ApiOperation({ summary: "Engine state of an auction (confidential values only with bidding.confidential)" })
  async state(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) a: string): Promise<ManageAuctionEngineDto> {
    const ref = await this.refs.houseAuction(house, a);
    const confidential = this.confidential(house);
    const info = await this.queries.execInfo(this.prisma.client, ref.auctionId);
    const rows = await this.queries.lotRows(this.prisma.client, ref.auctionId, { publishedOnly: false });
    const awards = await this.prisma.client.auctionAward.findMany({ where: { auctionId: ref.auctionId }, orderBy: { closedAt: "asc" }, select: { hammerMinor: true, currency: true, status: true, belowReserveOverride: true, closedAt: true, lot: { select: { lotNumber: true } }, winner: { select: { id: true, name: true } }, ruleVersion: { select: { version: true } } } });
    const exec = await this.prisma.client.auctionExecution.findUnique({ where: { auctionId: ref.auctionId }, select: { ruleVersionId: true } });
    return {
      auctionSlug: ref.slug,
      runState: info.runState,
      isExternalHistorical: ref.isExternalHistorical,
      engineEnabled: info.rules !== null,
      rules: exec ? await this.rules.staffDto(exec.ruleVersionId) : null,
      sequence: Number(info.sequence),
      stateVersion: Number(info.stateVersion),
      lots: await this.engine.manageLots(this.prisma.client, ref.auctionId, rows, info, confidential),
      awards: awards.map((w): AwardDto => ({ lotNumber: w.lot.lotNumber, winner: { userId: w.winner.id, name: w.winner.name }, hammerPrice: { amountMinor: w.hammerMinor.toString(), currency: w.currency }, status: w.status, belowReserveOverride: w.belowReserveOverride, ruleVersion: w.ruleVersion.version, closedAt: w.closedAt.toISOString() })),
    };
  }

  @Post("auctions/:auctionSlug/engine/commands")
  @RequirePermission("auction.operate")
  @ApiOperation({ summary: "Auction execution transition (ENABLE_PRE_BIDDING, START, PAUSE, RESUME, COMPLETE, CANCEL)" })
  async auctionCommand(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: AuctionCommandBody, @RequestId() rid: string | null, @Res({ passthrough: true }) res: Response) {
    if (!hasPermission(house.role, AUCTION_COMMAND_PERMISSION[body.command])) throw forbidden();
    const ref = await this.refs.houseAuction(house, a);
    assertNotHistorical(ref);
    await assertNoLiveSession(this.prisma, ref.auctionId);
    return send<EngineCommandResultDto>(res, await this.engine.auctionCommand(ref, actor.userId, body.command, body.idempotencyKey, body.reason ?? null, rid), rid);
  }

  @Post("auctions/:auctionSlug/lots/:lotNumber/engine/commands")
  @RequirePermission("auction.operate")
  @ApiOperation({ summary: "Lot execution transition (OPEN, PAUSE, RESUME, BEGIN_CLOSING, CLOSE, PASS, WITHDRAW, CANCEL, REOPEN)" })
  async lotCommand(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Param("lotNumber", LotNumberPipe) n: string, @Body() body: LotCommandBody, @RequestId() rid: string | null, @Res({ passthrough: true }) res: Response) {
    if (!hasPermission(house.role, LOT_COMMAND_PERMISSION[body.command])) throw forbidden();
    const override = Boolean(body.sellBelowReserve);
    if (override) {
      if (body.command !== "CLOSE") throw forbidden("RESERVE_OVERRIDE_ONLY_ON_CLOSE");
      if (!hasPermission(house.role, "auction.correct")) throw forbidden("RESERVE_OVERRIDE_REQUIRES_ELEVATED_PERMISSION");
      if (!body.reason || body.reason.trim().length < 5) throw new ApiException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Request validation failed", [{ field: "reason", issue: "REASON_REQUIRED" }]);
    }
    const ref = await this.refs.houseLot(house, a, n);
    assertNotHistorical(ref);
    await assertNoLiveSession(this.prisma, ref.auctionId);
    const r = await this.engine.lotCommand(ref, actor.userId, body.command, { key: body.idempotencyKey, reason: body.reason ?? null, expectedStateVersion: body.expectedStateVersion, sellBelowReserve: override, overrideAuthorized: override, confidential: this.confidential(house) }, rid);
    return send<EngineCommandResultDto>(res, r, rid);
  }

  @Post("auctions/:auctionSlug/lots/:lotNumber/corrections")
  @RequirePermission("auction.correct")
  @ApiOperation({ summary: "Administrative correction (VOID_BID before closure, VOID_AWARD after) — audited, never a silent edit" })
  async correction(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Param("lotNumber", LotNumberPipe) n: string, @Body() body: CorrectionBody, @RequestId() rid: string | null, @Res({ passthrough: true }) res: Response) {
    const ref = await this.refs.houseLot(house, a, n);
    assertNotHistorical(ref);
    return send<EngineCommandResultDto>(res, await this.engine.correction(ref, actor.userId, { type: body.type, bidSequence: body.bidSequence, reason: body.reason, key: body.idempotencyKey, confidential: this.confidential(house) }, rid), rid);
  }

  @Get("auctions/:auctionSlug/engine/events")
  @RequirePermission("catalog.view")
  async events(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) a: string, @Query() q: StaffEventsQuery): Promise<StaffAuctionEventDto[]> {
    const ref = await this.refs.houseAuction(house, a);
    let lotId: string | null = null;
    if (q.lot) lotId = (await this.refs.houseLot(house, a, q.lot.toUpperCase())).lotId;
    return this.queries.staffEvents(ref.auctionId, lotId, q.after ?? 0, Math.min(q.limit ?? 200, 1000), this.confidential(house));
  }

  @Sse("auctions/:auctionSlug/engine/stream")
  @RequirePermission("catalog.view")
  async stream(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) a: string): Promise<Observable<MessageEvent>> {
    const ref = await this.refs.houseAuction(house, a);
    const confidential = this.confidential(house);
    const events = this.hub.events$.pipe(
      filter((e) => e.auctionId === ref.auctionId && e.houseId === house.id),
      map((e) => ({ type: "staff-event", data: { type: e.type, lotNumber: e.lotNumber, sequence: Number(e.sequence), publicSequence: e.publicSequence === null ? null : Number(e.publicSequence), visibility: e.visibility, stateVersion: Number(e.stateVersion), occurredAt: e.occurredAt.toISOString(), payload: confidential ? { ...(e.publicPayload ?? {}), private: e.privatePayload } : (e.publicPayload ?? {}) } })),
    );
    return merge(events, heartbeat());
  }
}

/* ======================================================================================== */
/* Platform health (super admin)                                                             */
/* ======================================================================================== */

@ApiTags("admin")
@Controller("admin/engine")
@UseGuards(SuperAdminGuard)
export class EngineHealthController {
  constructor(
    private readonly metrics: EngineMetrics,
    private readonly outbox: OutboxDispatcher,
    private readonly hub: RealtimeHub,
  ) {}

  @Get("health")
  @ApiOperation({ summary: "Engine metrics, outbox backlog and realtime listener state" })
  async health() {
    return { metrics: this.metrics.snapshot(), outbox: await this.outbox.health(), realtime: { listenerConnected: this.hub.connected } };
  }
}
