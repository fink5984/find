/**
 * Live session lifecycle (package 04): creation, configuration, preparation checklist, readiness,
 * private rehearsal (sandbox copy), staff assignment, floor paddles, telephone assignments and
 * hall display access. Execution itself (start, lots, bids, closing) is LiveCommandService → engine.
 */
import { createHash, randomBytes } from "node:crypto";
import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import { hasPermission, type CreateLiveSessionInput, type CreatePhoneAssignmentInput, type EligibleBidderDto, type HallDisplayAccessDto, type HallDisplayCreatedDto, type HallDisplayMode, type LivePaddleDto, type LivePhoneStatus, type LiveStaffRole, type PreparationCheckDto, type PreparationDto, type RegisterPaddleInput } from "@find/contracts";
import { ApiException, conflict, forbidden, invalid, notFound } from "../../../common/errors.js";
import { APP_CONFIG, type AppConfig } from "../../../config/app-config.js";
import { PrismaService } from "../../../database/prisma.service.js";
import type { Actor, HouseContext } from "../../identity/guards.js";
import { OutboxDispatcher } from "../../auction-engine/events/outbox.dispatcher.js";
import { RealtimeHub } from "../../auction-engine/events/realtime.hub.js";
import { RulesService } from "../../auction-engine/application/rules.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { uuidv7 } from "../../auction-engine/infrastructure/ids.js";
import type { Tx } from "../../auction-engine/infrastructure/engine.repository.js";
import { deriveStatus } from "../domain/live-domain.js";
import { LiveHub } from "../events/live-hub.js";
import { appendLiveEvent, lockSession } from "../infrastructure/live.repository.js";
import { MEDIA_PROVIDER, type MediaProvider } from "../media/media-provider.js";
import { LiveQueries, type SessionInfo } from "./live-queries.service.js";

const SUPPORTED_CURRENCIES = ["ILS", "USD", "EUR", "GBP"];

export const hashDisplaySecret = (secret: string): string => createHash("sha256").update(secret, "utf8").digest("hex");

function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!local || !domain) return "***";
  return `${local.slice(0, 1)}***@${domain}`;
}

@Injectable()
export class LiveSessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queries: LiveQueries,
    private readonly rules: RulesService,
    private readonly outbox: OutboxDispatcher,
    private readonly realtime: RealtimeHub,
    private readonly hub: LiveHub,
    private readonly settings: SettingsService,
    @Inject(MEDIA_PROVIDER) private readonly media: MediaProvider,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** House-scoped auction reference (staff). Non-members never reach this (HouseAccessGuard → 404). */
  async houseAuction(house: HouseContext, auctionSlug: string) {
    const a = await this.prisma.client.auction.findFirst({
      where: { houseId: house.id, slug: auctionSlug },
      select: { id: true, slug: true, title: true, format: true, runState: true, publicationStatus: true, isExternalHistorical: true, isSandbox: true, currency: true },
    });
    if (!a) throw notFound("Auction");
    return a;
  }

  async session(house: HouseContext, auctionSlug: string): Promise<SessionInfo> {
    const a = await this.houseAuction(house, auctionSlug);
    const s = await this.queries.sessionByAuction(a.id);
    if (!s || s.houseId !== house.id) throw notFound("LiveSession");
    return s;
  }

  /* ------------------------------------------------------------------ */
  /* Creation                                                            */
  /* ------------------------------------------------------------------ */

  async create(house: HouseContext, actor: Actor, auctionSlug: string, input: CreateLiveSessionInput): Promise<SessionInfo> {
    const a = await this.houseAuction(house, auctionSlug);
    // Imported historical auctions never enter live execution (also enforced by a DB trigger).
    if (a.isExternalHistorical) throw new ApiException(HttpStatus.CONFLICT, "HISTORICAL_AUCTION_NOT_BIDDABLE", "HISTORICAL_AUCTION_NOT_BIDDABLE");
    if (a.format !== "LIVE") throw conflict("LIVE_FORMAT_REQUIRED");
    if (a.runState === "CLOSED" || a.runState === "CANCELLED") throw conflict("AUCTION_ALREADY_ENDED");
    const existing = await this.queries.sessionByAuction(a.id);
    if (existing) return existing;
    await this.insertSession(house.id, a.id, actor.userId, a.isSandbox ? "SIMULATION" : "PRODUCTION", null, input, a.isSandbox);
    return (await this.queries.sessionByAuction(a.id))!;
  }

  /** Shared by production sessions, rehearsals and the simulator. Idempotent per auction. */
  async insertSession(houseId: string, auctionId: string, actorUserId: string, kind: "PRODUCTION" | "REHEARSAL" | "SIMULATION", sourceAuctionId: string | null, input: CreateLiveSessionInput, allLots: boolean): Promise<string> {
    if (input.autoAdvanceSeconds !== undefined && input.autoAdvanceSeconds !== null && (input.autoAdvanceSeconds < 3 || input.autoAdvanceSeconds > 600)) throw invalid("autoAdvanceSeconds", "OUT_OF_RANGE");
    // House live defaults (Phase 04.5 settings) initialise what the request does not specify.
    const eff = await this.settings.houseEffective(houseId);
    const dv = <T>(k: string, fallback: T): T => (eff.get(k)?.value as T | undefined) ?? fallback;
    input = {
      autoAdvanceSeconds: input.autoAdvanceSeconds !== undefined ? input.autoAdvanceSeconds : dv<number | null>("live.autoAdvanceSeconds", null),
      broadcastFailurePolicy: input.broadcastFailurePolicy ?? dv("live.broadcastFailurePolicy", "CONTINUE_WITH_WARNING"),
      publicBidSources: input.publicBidSources ?? dv("live.publicBidSources", true),
    };
    const id = uuidv7();
    try {
      await this.prisma.client.$transaction(async (tx) => {
        await tx.$executeRaw`
          INSERT INTO live_session (id, house_id, auction_id, kind, source_auction_id, auto_advance_seconds, broadcast_failure_policy, public_bid_sources, created_by_user_id)
          VALUES (${id}::uuid, ${houseId}::uuid, ${auctionId}::uuid, ${kind}::live_session_kind, ${sourceAuctionId}::uuid, ${input.autoAdvanceSeconds ?? null},
                  ${input.broadcastFailurePolicy ?? "CONTINUE_WITH_WARNING"}, ${input.publicBidSources ?? true}, ${actorUserId}::uuid)`;
        await tx.$executeRaw`INSERT INTO live_operator_lease (session_id, house_id) VALUES (${id}::uuid, ${houseId}::uuid)`;
        // Execution queue in catalogue order; catalogue numbers and sort order are never modified.
        if (allLots) {
          await tx.$executeRaw`
            INSERT INTO live_queue_entry (session_id, house_id, lot_id, position)
            SELECT ${id}::uuid, l.house_id, l.id, (row_number() OVER (ORDER BY l.sort_order) - 1)::int FROM lot l WHERE l.auction_id = ${auctionId}::uuid`;
        } else {
          await tx.$executeRaw`
            INSERT INTO live_queue_entry (session_id, house_id, lot_id, position)
            SELECT ${id}::uuid, l.house_id, l.id, (row_number() OVER (ORDER BY l.sort_order) - 1)::int FROM lot l WHERE l.auction_id = ${auctionId}::uuid AND l.publication_status = 'PUBLISHED'`;
        }
        await tx.$executeRaw`INSERT INTO live_session_staff (session_id, house_id, user_id, role, assigned_by_user_id) VALUES (${id}::uuid, ${houseId}::uuid, ${actorUserId}::uuid, 'SUPERVISOR', ${actorUserId}::uuid)`;
        await appendLiveEvent(tx as Tx, { id, house_id: houseId }, "SessionCreated", "STAFF", actorUserId, { kind });
      });
    } catch (error) {
      const code = (error as { code?: string; meta?: { code?: string } }).meta?.code ?? (error as { code?: string }).code;
      if (code === "23505" || code === "P2002") {
        const s = await this.prisma.client.liveSession.findUnique({ where: { auctionId }, select: { id: true } });
        if (s) return s.id;
      }
      if (String((error as Error).message ?? "").includes("HISTORICAL_AUCTION_NOT_BIDDABLE")) throw new ApiException(HttpStatus.CONFLICT, "HISTORICAL_AUCTION_NOT_BIDDABLE", "HISTORICAL_AUCTION_NOT_BIDDABLE");
      throw error;
    }
    return id;
  }

  /**
   * Private rehearsal: a sandbox COPY of the auction (lots, prices, reserves, images), never public,
   * with approved rehearsal registrations for the house staff. Rehearsal bids, awards and exposure
   * live only on the copy, so they can never affect the real sale.
   */
  async createRehearsal(house: HouseContext, actor: Actor, auctionSlug: string): Promise<{ auctionSlug: string }> {
    const a = await this.houseAuction(house, auctionSlug);
    if (a.isExternalHistorical) throw new ApiException(HttpStatus.CONFLICT, "HISTORICAL_AUCTION_NOT_BIDDABLE", "HISTORICAL_AUCTION_NOT_BIDDABLE");
    if (a.isSandbox) throw conflict("ALREADY_A_SANDBOX");
    const src = await this.prisma.client.auction.findUniqueOrThrow({ where: { id: a.id } });
    const n = await this.prisma.client.auction.count({ where: { houseId: house.id, slug: { startsWith: `rehearsal-${a.slug}`.slice(0, 70) } } });
    const slug = `rehearsal-${a.slug}`.slice(0, 70) + `-${n + 1}`;
    const newId = uuidv7();
    await this.prisma.client.$transaction(async (tx) => {
      await tx.auction.create({
        data: {
          id: newId,
          houseId: house.id,
          slug,
          title: `${src.title} (rehearsal)`.slice(0, 200),
          description: src.description,
          format: "LIVE",
          startsAt: new Date(),
          timezone: src.timezone,
          currency: src.currency,
          buyerPremiumBps: src.buyerPremiumBps,
          taxRateBps: src.taxRateBps,
          taxBase: src.taxBase,
          terms: src.terms,
          isSandbox: true,
        },
      });
      const lots = await tx.lot.findMany({ where: { auctionId: a.id, publicationStatus: "PUBLISHED" }, orderBy: { sortOrder: "asc" }, include: { images: true } });
      for (const l of lots) {
        const lotId = uuidv7();
        await tx.lot.create({
          data: { id: lotId, houseId: house.id, auctionId: newId, lotNumber: l.lotNumber, sortOrder: l.sortOrder, title: l.title, subtitle: l.subtitle, description: l.description, conditionReport: l.conditionReport, startingPriceMinor: l.startingPriceMinor, estimateLowMinor: l.estimateLowMinor, estimateHighMinor: l.estimateHighMinor, reservePriceMinor: l.reservePriceMinor },
        });
        for (const img of l.images) {
          await tx.lotImage.create({ data: { houseId: house.id, lotId, assetId: null, position: img.position, storageKey: img.storageKey, thumbKey: img.thumbKey, width: img.width, height: img.height, altText: img.altText } });
        }
      }
      // Rehearsal bidders: the house's active staff, approved on the COPY only (fictional limits none).
      const staff = await tx.houseMembership.findMany({ where: { houseId: house.id, status: "ACTIVE" }, select: { userId: true } });
      for (const m of staff) {
        await tx.bidderRegistration.create({ data: { houseId: house.id, auctionId: newId, userId: m.userId, status: "APPROVED", decidedAt: new Date(), decidedById: actor.userId } });
      }
    });
    await this.insertSession(house.id, newId, actor.userId, "REHEARSAL", a.id, {}, true);
    return { auctionSlug: slug };
  }

  async updateSettings(s: SessionInfo, actor: Actor, input: CreateLiveSessionInput): Promise<void> {
    if (s.status === "COMPLETED" || s.status === "CANCELLED") throw conflict("LIVE_SESSION_ENDED");
    if (input.autoAdvanceSeconds !== undefined && input.autoAdvanceSeconds !== null && (input.autoAdvanceSeconds < 3 || input.autoAdvanceSeconds > 600)) throw invalid("autoAdvanceSeconds", "OUT_OF_RANGE");
    await this.prisma.client.$transaction(async (tx) => {
      await lockSession(tx as Tx, s.id, "UPDATE");
      await tx.liveSession.update({
        where: { id: s.id },
        data: {
          ...(input.autoAdvanceSeconds !== undefined ? { autoAdvanceSeconds: input.autoAdvanceSeconds } : {}),
          ...(input.broadcastFailurePolicy ? { broadcastFailurePolicy: input.broadcastFailurePolicy } : {}),
          ...(input.publicBidSources !== undefined ? { publicBidSources: input.publicBidSources } : {}),
          updatedAt: new Date(),
        },
      });
      // Settings changes are audited; the public event carries no detail except bid-source display.
      await appendLiveEvent(tx as Tx, { id: s.id, house_id: s.houseId }, "SessionSettingsChanged", "PUBLIC", actor.userId, { publicBidSources: input.publicBidSources ?? null });
    });
  }

  async assignStaff(s: SessionInfo, house: HouseContext, actor: Actor, userId: string, role: LiveStaffRole, remove: boolean): Promise<void> {
    const m = await this.prisma.client.houseMembership.findFirst({ where: { houseId: house.id, userId, status: "ACTIVE" }, select: { role: true } });
    if (!m) throw notFound("Member");
    if (!remove && (role === "AUCTIONEER" || role === "CLERK" || role === "SECONDARY_OPERATOR" || role === "SUPERVISOR") && !hasPermission(m.role, "auction.operate")) throw conflict("MEMBER_CANNOT_OPERATE");
    if (!remove && role === "BROADCASTER" && !hasPermission(m.role, "live.broadcast")) throw conflict("MEMBER_CANNOT_BROADCAST");
    await this.prisma.client.$transaction(async (tx) => {
      await lockSession(tx as Tx, s.id, "UPDATE");
      if (remove) await tx.liveSessionStaff.deleteMany({ where: { sessionId: s.id, userId, role } });
      else await tx.liveSessionStaff.upsert({ where: { sessionId_userId_role: { sessionId: s.id, userId, role } }, create: { sessionId: s.id, houseId: s.houseId, userId, role, assignedByUserId: actor.userId }, update: {} });
      await appendLiveEvent(tx as Tx, { id: s.id, house_id: s.houseId }, remove ? "StaffUnassigned" : "StaffAssigned", "STAFF", actor.userId, { userId, role });
    });
  }

  /* ------------------------------------------------------------------ */
  /* Preparation                                                         */
  /* ------------------------------------------------------------------ */

  async preparation(s: SessionInfo): Promise<PreparationDto> {
    const checks: PreparationCheckDto[] = [];
    const add = (code: string, severity: "BLOCKING" | "WARNING", ok: boolean, detail: PreparationCheckDto["detail"] = null) => checks.push({ code, severity, ok, detail });
    const db = this.prisma.client;
    const a = await db.auction.findUniqueOrThrow({ where: { id: s.auctionId }, select: { publicationStatus: true, currency: true, isExternalHistorical: true, isSandbox: true, format: true } });
    const q = await this.queries.cards(s.id);
    const eligible = q.filter((r) => r.status === "QUEUED" || r.status === "PRE_BIDDING").length;
    add("NOT_HISTORICAL", "BLOCKING", !a.isExternalHistorical);
    add("LIVE_FORMAT", "BLOCKING", a.format === "LIVE");
    add("CATALOG_EXISTS", "BLOCKING", q.length > 0, { lots: q.length });
    add("ELIGIBLE_LOTS", "BLOCKING", eligible > 0, { eligible });
    add("AUCTION_PUBLISHED", "BLOCKING", a.isSandbox || a.publicationStatus === "PUBLISHED");
    add("CURRENCY_CONFIGURED", "BLOCKING", SUPPORTED_CURRENCIES.includes(a.currency), { currency: a.currency });
    const prices = await db.$queryRaw<{ bad_start: bigint; bad_reserve: bigint }[]>`
      SELECT count(*) FILTER (WHERE l.starting_price_minor <= 0) AS bad_start,
             count(*) FILTER (WHERE l.reserve_price_minor IS NOT NULL AND l.reserve_price_minor > 0 AND l.reserve_price_minor < l.starting_price_minor) AS bad_reserve
        FROM live_queue_entry q JOIN lot l ON l.id = q.lot_id WHERE q.session_id = ${s.id}::uuid`;
    add("STARTING_PRICES_VALID", "BLOCKING", (prices[0]?.bad_start ?? 0n) === 0n, { invalid: Number(prices[0]?.bad_start ?? 0n) });
    add("RESERVES_CONSISTENT", "WARNING", (prices[0]?.bad_reserve ?? 0n) === 0n, { belowStartingPrice: Number(prices[0]?.bad_reserve ?? 0n) });
    const exec = await db.auctionExecution.findUnique({ where: { auctionId: s.auctionId }, select: { ruleVersionId: true } });
    if (exec) {
      let schedOk = true;
      try {
        await this.rules.staffDto(exec.ruleVersionId);
      } catch {
        schedOk = false;
      }
      add("BIDDING_RULES", "BLOCKING", schedOk, { configured: true });
    } else {
      add("BIDDING_RULES", "WARNING", false, { configured: false, defaultAppliesAtStart: true });
    }
    const staff = await db.liveSessionStaff.findMany({ where: { sessionId: s.id }, select: { role: true } });
    const operators = await db.houseMembership.findMany({ where: { houseId: s.houseId, status: "ACTIVE" }, select: { role: true } });
    add("AUCTIONEER_ASSIGNED", "WARNING", staff.some((r) => r.role === "AUCTIONEER"));
    add("CLERK_ASSIGNED", "WARNING", staff.some((r) => r.role === "CLERK" || r.role === "SECONDARY_OPERATOR"));
    add("OPERATOR_PERMISSIONS", "BLOCKING", operators.some((m) => hasPermission(m.role, "auction.operate")));
    const approved = await db.bidderRegistration.count({ where: { auctionId: s.auctionId, status: "APPROVED" } });
    add("APPROVED_BIDDERS", "WARNING", approved > 0, { approved });
    const advance = await db.proxyInstruction.count({ where: { auctionId: s.auctionId, status: "ACTIVE" } });
    add("ADVANCE_BIDS", "WARNING", true, { active: advance });
    const b = await this.queries.broadcastState(s.id);
    add("MEDIA_PROVIDER_CONFIGURED", "WARNING", this.media.available, { provider: this.media.name });
    add("BROADCAST_TESTED", "WARNING", b.status === "LIVE", { status: b.status });
    const realtimeOn = this.config.engine.realtimeEnabled;
    add("REALTIME_OPERATIONAL", "BLOCKING", !realtimeOn || (this.realtime.connected && this.hub.connected), { enabled: realtimeOn });
    let backlogOk: boolean;
    let backlog = 0;
    try {
      const h = (await this.outbox.health()) as unknown as { pending?: number; backlog?: number };
      backlog = Number(h.pending ?? h.backlog ?? 0);
      backlogOk = backlog < 1000;
    } catch {
      backlogOk = false;
    }
    add("ENGINE_HEALTHY", "BLOCKING", backlogOk, { outboxBacklog: backlog });
    const blocking = checks.filter((c) => c.severity === "BLOCKING" && !c.ok).length;
    return { status: s.status, checks, blocking, warnings: checks.filter((c) => c.severity === "WARNING" && !c.ok).length, ready: blocking === 0 };
  }

  async markReady(s: SessionInfo, actor: Actor, ready: boolean): Promise<PreparationDto> {
    const prep = await this.preparation(s);
    if (ready && !prep.ready) throw new ApiException(HttpStatus.CONFLICT, "LIVE_SESSION_NOT_ACTIVE", "PREPARATION_BLOCKED", prep.checks.filter((c) => c.severity === "BLOCKING" && !c.ok).map((c) => ({ field: c.code, issue: "BLOCKING" })));
    await this.prisma.client.$transaction(async (tx) => {
      const row = await lockSession(tx as Tx, s.id, "UPDATE");
      if (!row) throw notFound("LiveSession");
      if (row.run_state !== "UPCOMING" && row.run_state !== "PRE_BIDDING") throw conflict("LIVE_SESSION_ALREADY_STARTED");
      await tx.$executeRaw`UPDATE live_session SET prep_status = ${ready ? "READY" : "PREPARING"}::live_prep_status, ready_at = CASE WHEN ${ready}::boolean THEN now() ELSE NULL END WHERE id = ${s.id}::uuid`;
      await appendLiveEvent(tx as Tx, { id: s.id, house_id: s.houseId }, ready ? "SessionReady" : "SessionPreparing", "PUBLIC", actor.userId);
    });
    return { ...prep, status: deriveStatus(ready ? "READY" : "PREPARING", s.runState) };
  }

  /* ------------------------------------------------------------------ */
  /* Floor paddles and telephone bidders                                 */
  /* ------------------------------------------------------------------ */

  async searchBidders(s: SessionInfo, q: string): Promise<EligibleBidderDto[]> {
    const term = q.trim().toLowerCase();
    if (term.length < 2) return [];
    const rows = await this.prisma.client.$queryRaw<{ user_id: string; name: string; email: string; status: string; paddle: string | null }[]>`
      SELECT r.user_id, u.name, u.email, r.status::text AS status,
             (SELECT p.paddle_number FROM live_paddle p WHERE p.session_id = ${s.id}::uuid AND p.bidder_user_id = r.user_id AND p.revoked_at IS NULL) AS paddle
        FROM bidder_registration r JOIN app_user u ON u.id = r.user_id
       WHERE r.auction_id = ${s.auctionId}::uuid AND (lower(u.name) LIKE ${"%" + term.replace(/[%_\\]/g, "") + "%"} OR lower(u.email) LIKE ${term.replace(/[%_\\]/g, "") + "%"})
       ORDER BY u.name LIMIT 20`;
    return rows.map((r) => ({ userId: r.user_id, name: r.name, emailMasked: maskEmail(r.email), approved: r.status === "APPROVED", paddleNumber: r.paddle }));
  }

  async paddles(s: SessionInfo): Promise<LivePaddleDto[]> {
    const rows = await this.prisma.client.$queryRaw<{ id: string; paddle_number: string; user_id: string; name: string; identity_verified: boolean; approved: boolean }[]>`
      SELECT p.id, p.paddle_number, p.bidder_user_id AS user_id, u.name, p.identity_verified,
             EXISTS (SELECT 1 FROM bidder_registration r WHERE r.auction_id = ${s.auctionId}::uuid AND r.user_id = p.bidder_user_id AND r.status = 'APPROVED') AS approved
        FROM live_paddle p JOIN app_user u ON u.id = p.bidder_user_id
       WHERE p.session_id = ${s.id}::uuid AND p.revoked_at IS NULL ORDER BY length(p.paddle_number), p.paddle_number`;
    return rows.map((r) => ({ id: r.id, paddleNumber: r.paddle_number, bidder: { userId: r.user_id, name: r.name }, identityVerified: r.identity_verified, approved: r.approved }));
  }

  /** Paddles are assigned only to registered, APPROVED bidders of this auction. */
  async registerPaddle(s: SessionInfo, actor: Actor, input: RegisterPaddleInput): Promise<LivePaddleDto> {
    const paddleNumber = input.paddleNumber.trim().toUpperCase();
    if (!/^[0-9]{1,5}[A-Z]?$/.test(paddleNumber)) throw invalid("paddleNumber", "FORMAT");
    const reg = await this.prisma.client.bidderRegistration.findUnique({ where: { auctionId_userId: { auctionId: s.auctionId, userId: input.bidderUserId } }, select: { status: true } });
    if (!reg || reg.status !== "APPROVED") throw new ApiException(HttpStatus.CONFLICT, "BIDDER_NOT_APPROVED", "BIDDER_NOT_APPROVED", [{ field: "bidderUserId", issue: "NOT_APPROVED_FOR_AUCTION" }]);
    try {
      await this.prisma.client.$transaction(async (tx) => {
        await lockSession(tx as Tx, s.id, "UPDATE");
        await tx.livePaddle.create({ data: { id: uuidv7(), sessionId: s.id, houseId: s.houseId, paddleNumber, bidderUserId: input.bidderUserId, identityVerified: input.identityVerified, registeredByUserId: actor.userId } });
        await appendLiveEvent(tx as Tx, { id: s.id, house_id: s.houseId }, "PaddleRegistered", "STAFF", actor.userId, { paddleNumber, identityVerified: input.identityVerified });
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "P2002" || String((error as Error).message).includes("live_paddle_active")) throw conflict("PADDLE_ALREADY_ASSIGNED");
      throw error;
    }
    return (await this.paddles(s)).find((p) => p.paddleNumber === paddleNumber)!;
  }

  async revokePaddle(s: SessionInfo, actor: Actor, paddleId: string): Promise<void> {
    await this.prisma.client.$transaction(async (tx) => {
      await lockSession(tx as Tx, s.id, "UPDATE");
      const n = await tx.livePaddle.updateMany({ where: { id: paddleId, sessionId: s.id, revokedAt: null }, data: { revokedAt: new Date() } });
      if (n.count !== 1) throw notFound("Paddle");
      await appendLiveEvent(tx as Tx, { id: s.id, house_id: s.houseId }, "PaddleRevoked", "STAFF", actor.userId, { paddleId });
    });
  }

  async createPhoneAssignments(s: SessionInfo, house: HouseContext, actor: Actor, input: CreatePhoneAssignmentInput): Promise<void> {
    if (!input.lotNumbers.length || input.lotNumbers.length > 200) throw invalid("lotNumbers", "COUNT");
    const reg = await this.prisma.client.bidderRegistration.findUnique({ where: { auctionId_userId: { auctionId: s.auctionId, userId: input.bidderUserId } }, select: { status: true } });
    if (!reg || reg.status !== "APPROVED") throw new ApiException(HttpStatus.CONFLICT, "BIDDER_NOT_APPROVED", "BIDDER_NOT_APPROVED", [{ field: "bidderUserId", issue: "NOT_APPROVED_FOR_AUCTION" }]);
    const staff = await this.prisma.client.houseMembership.findFirst({ where: { houseId: house.id, userId: input.staffUserId, status: "ACTIVE" }, select: { role: true } });
    if (!staff || !hasPermission(staff.role, "live.phone_bid")) throw conflict("STAFF_CANNOT_REPRESENT_PHONE_BIDDERS");
    const lots = await this.prisma.client.lot.findMany({ where: { auctionId: s.auctionId, lotNumber: { in: input.lotNumbers.map((n) => n.toUpperCase()) } }, select: { id: true } });
    if (lots.length !== new Set(input.lotNumbers.map((n) => n.toUpperCase())).size) throw notFound("Lot");
    await this.prisma.client.$transaction(async (tx) => {
      await lockSession(tx as Tx, s.id, "UPDATE");
      for (const l of lots) {
        const exists = await tx.livePhoneAssignment.findFirst({ where: { lotId: l.id, bidderUserId: input.bidderUserId, status: { not: "CANCELLED" } }, select: { id: true } });
        if (exists) continue;
        await tx.livePhoneAssignment.create({ data: { id: uuidv7(), sessionId: s.id, houseId: s.houseId, lotId: l.id, bidderUserId: input.bidderUserId, staffUserId: input.staffUserId, createdByUserId: actor.userId } });
      }
      await appendLiveEvent(tx as Tx, { id: s.id, house_id: s.houseId }, "PhoneBidderAssigned", "STAFF", actor.userId, { lots: lots.length });
    });
  }

  async setPhoneStatus(s: SessionInfo, actor: Actor, id: string, status: LivePhoneStatus): Promise<void> {
    const a = await this.prisma.client.livePhoneAssignment.findFirst({ where: { id, sessionId: s.id }, select: { staffUserId: true } });
    if (!a) throw notFound("PhoneAssignment");
    await this.prisma.client.$transaction(async (tx) => {
      await lockSession(tx as Tx, s.id, "UPDATE");
      await tx.livePhoneAssignment.update({ where: { id }, data: { status, updatedAt: new Date() } });
      await appendLiveEvent(tx as Tx, { id: s.id, house_id: s.houseId }, "PhoneBidderStatusChanged", "STAFF", actor.userId, { id, status });
    });
  }

  /* ------------------------------------------------------------------ */
  /* Hall displays                                                       */
  /* ------------------------------------------------------------------ */

  async displays(s: SessionInfo): Promise<HallDisplayAccessDto[]> {
    const rows = await this.prisma.client.hallDisplayAccess.findMany({ where: { sessionId: s.id }, orderBy: { createdAt: "desc" } });
    return rows.map((r) => ({ id: r.id, label: r.label, mode: r.mode as HallDisplayMode, createdAt: r.createdAt.toISOString(), expiresAt: r.expiresAt.toISOString(), revoked: r.revokedAt !== null, lastSeenAt: r.lastSeenAt?.toISOString() ?? null }));
  }

  async createDisplay(s: SessionInfo, actor: Actor, label: string, mode: HallDisplayMode, ttlHours: number): Promise<HallDisplayCreatedDto> {
    if (!label.trim() || label.length > 80) throw invalid("label", "LENGTH");
    if (!Number.isInteger(ttlHours) || ttlHours < 1 || ttlHours > 72) throw invalid("ttlHours", "OUT_OF_RANGE");
    const secret = randomBytes(32).toString("base64url");
    const id = uuidv7();
    const expiresAt = new Date(Date.now() + ttlHours * 3600_000);
    await this.prisma.client.$transaction(async (tx) => {
      await lockSession(tx as Tx, s.id, "UPDATE");
      await tx.hallDisplayAccess.create({ data: { id, sessionId: s.id, houseId: s.houseId, label: label.trim(), tokenHash: hashDisplaySecret(secret), mode, createdByUserId: actor.userId, expiresAt } });
      await appendLiveEvent(tx as Tx, { id: s.id, house_id: s.houseId }, "HallDisplayCreated", "STAFF", actor.userId, { displayId: id, mode });
    });
    return { id, label: label.trim(), mode, createdAt: new Date().toISOString(), expiresAt: expiresAt.toISOString(), revoked: false, lastSeenAt: null, secret };
  }

  async revokeDisplay(s: SessionInfo, actor: Actor, id: string): Promise<void> {
    await this.prisma.client.$transaction(async (tx) => {
      await lockSession(tx as Tx, s.id, "UPDATE");
      const n = await tx.hallDisplayAccess.updateMany({ where: { id, sessionId: s.id, revokedAt: null }, data: { revokedAt: new Date() } });
      if (n.count !== 1) throw notFound("HallDisplay");
      await appendLiveEvent(tx as Tx, { id: s.id, house_id: s.houseId }, "HallDisplayRevoked", "STAFF", actor.userId, { displayId: id });
    });
  }

  /** Resolves a display secret to its session; refuses revoked/expired access. */
  async resolveDisplay(secret: string | undefined): Promise<{ session: SessionInfo; mode: HallDisplayMode; id: string }> {
    if (!secret || secret.length < 20 || secret.length > 100) throw forbidden("DISPLAY_ACCESS_DENIED");
    const row = await this.prisma.client.hallDisplayAccess.findUnique({ where: { tokenHash: hashDisplaySecret(secret) }, select: { id: true, sessionId: true, mode: true, revokedAt: true, expiresAt: true, lastSeenAt: true, session: { select: { auctionId: true } } } });
    if (!row || row.revokedAt || row.expiresAt.getTime() <= Date.now()) throw forbidden("DISPLAY_ACCESS_DENIED");
    if (!row.lastSeenAt || Date.now() - row.lastSeenAt.getTime() > 60_000) await this.prisma.client.hallDisplayAccess.update({ where: { id: row.id }, data: { lastSeenAt: new Date() } });
    const session = await this.queries.sessionByAuction(row.session.auctionId);
    if (!session) throw forbidden("DISPLAY_ACCESS_DENIED");
    return { session, mode: row.mode as HallDisplayMode, id: row.id };
  }
}
