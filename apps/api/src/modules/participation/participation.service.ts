import { Inject, Injectable } from "@nestjs/common";
import type { MyRegistrationDto, PageDto, ParticipationEligibilityDto, RegistrationDto, RegistrationStatus } from "@find/contracts";
import { type Prisma } from "@find/db";
import { conflict, forbidden, invalid, notFound } from "../../common/errors.js";
import { skipTake, toPage } from "../../common/pagination.js";
import { APP_CONFIG, type AppConfig } from "../../config/app-config.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { money } from "../catalog/catalog.mapper.js";
import { publicAuctionWhere } from "../catalog/visibility.js";
import type { Actor, HouseContext } from "../identity/guards.js";
import { lockBidderExclusive } from "../auction-engine/infrastructure/engine.repository.js";
import { mailTemplates, MailService } from "../mail/mail.service.js";
import { SettingsService } from "../settings/settings.service.js";
import { JsonLogger } from "../../common/logger.js";
import type { RegistrationDecisionDto } from "../manage/dto.js";

/** Allowed source statuses per decision. */
const DECISIONS: Record<RegistrationDecisionDto["action"], { from: readonly RegistrationStatus[]; to: RegistrationStatus | null }> = {
  approve: { from: ["PENDING", "INFO_REQUESTED", "DECLINED"], to: "APPROVED" },
  decline: { from: ["PENDING", "INFO_REQUESTED"], to: "DECLINED" },
  request_info: { from: ["PENDING"], to: "INFO_REQUESTED" },
  set_limit: { from: ["APPROVED"], to: null },
  suspend: { from: ["APPROVED"], to: "SUSPENDED" },
  revoke: { from: ["APPROVED", "SUSPENDED"], to: "REVOKED" },
  reinstate: { from: ["SUSPENDED"], to: "APPROVED" },
};

const STATUS_TEXT: Record<RegistrationStatus, [string, string]> = {
  PENDING: ["ממתינה לאישור", "pending review"],
  INFO_REQUESTED: ["נדרש מידע נוסף", "more information requested"],
  APPROVED: ["אושרה", "approved"],
  DECLINED: ["נדחתה", "declined"],
  SUSPENDED: ["הושעתה", "suspended"],
  REVOKED: ["בוטלה", "revoked"],
  WITHDRAWN: ["בוטלה על ידך", "withdrawn"],
};

const regSelect = {
  id: true,
  status: true,
  biddingLimitMinor: true,
  perLotLimitMinor: true,
  buyerMessage: true,
  staffMessage: true,
  internalNote: true,
  decidedAt: true,
  createdAt: true,
  updatedAt: true,
  decidedById: true,
  user: { select: { id: true, name: true, email: true, emailVerified: true } },
  auction: { select: { slug: true, title: true, currency: true } },
  events: { orderBy: { occurredAt: "desc" }, select: { fromStatus: true, toStatus: true, actorUserId: true, note: true, biddingLimitMinor: true, occurredAt: true } },
} as const satisfies Prisma.BidderRegistrationSelect;

@Injectable()
export class ParticipationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly settings: SettingsService,
    private readonly logger: JsonLogger,
  ) {}

  /* ---------------------------------------------------------------- */
  /* Buyer side                                                        */
  /* ---------------------------------------------------------------- */

  private async publicAuction(houseSlug: string, auctionSlug: string) {
    const a = await this.prisma.client.auction.findFirst({
      where: { AND: [publicAuctionWhere, { slug: auctionSlug, house: { slug: houseSlug } }] },
      select: { id: true, houseId: true, title: true, runState: true, isExternalHistorical: true, registrationRequired: true, registrationClosesAt: true, currency: true },
    });
    if (!a) throw notFound("Auction");
    return a;
  }

  async request(actor: Actor, houseSlug: string, auctionSlug: string, message: string | null, requestId: string | null): Promise<MyRegistrationDto> {
    if (!actor.emailVerified) throw forbidden("EMAIL_NOT_VERIFIED");
    const a = await this.publicAuction(houseSlug, auctionSlug);
    if (!a.registrationRequired) throw conflict("REGISTRATION_NOT_REQUIRED");
    // Phase 04.6: finished, cancelled and imported historical sales never accept registrations.
    if (a.runState === "CLOSED" || a.runState === "CANCELLED" || a.isExternalHistorical) throw conflict("AUCTION_CLOSED");
    if (a.registrationClosesAt && a.registrationClosesAt < new Date()) throw conflict("REGISTRATION_CLOSED");

    const existing = await this.prisma.client.bidderRegistration.findUnique({ where: { auctionId_userId: { auctionId: a.id, userId: actor.userId } }, select: { id: true, status: true } });
    if (existing && existing.status !== "WITHDRAWN") throw conflict("ALREADY_REGISTERED");

    const id = await this.prisma.client.$transaction(async (tx) => {
      await lockBidderExclusive(tx, actor.userId); // every registration change is ordered with bid commands
      const reg = existing
        ? await tx.bidderRegistration.update({ where: { id: existing.id }, data: { status: "PENDING", buyerMessage: message, staffMessage: null, decidedAt: null, decidedById: null }, select: { id: true } })
        : await tx.bidderRegistration.create({ data: { houseId: a.houseId, auctionId: a.id, userId: actor.userId, buyerMessage: message }, select: { id: true } });
      await tx.bidderRegistrationEvent.create({ data: { registrationId: reg.id, houseId: a.houseId, actorUserId: actor.userId, fromStatus: existing?.status ?? null, toStatus: "PENDING", note: message } });
      await this.audit.record({ actorUserId: actor.userId, houseId: a.houseId, action: "registration.requested", targetType: "bidder_registration", targetId: reg.id, requestId }, tx);
      return reg.id;
    });
    await this.notifyStaff(a.houseId, a.title, actor.name);
    return this.mine(actor, id);
  }

  async respond(actor: Actor, id: string, message: string, requestId: string | null): Promise<MyRegistrationDto> {
    const reg = await this.prisma.client.bidderRegistration.findFirst({ where: { id, userId: actor.userId }, select: { id: true, status: true, houseId: true } });
    if (!reg) throw notFound("Registration");
    if (reg.status !== "INFO_REQUESTED") throw conflict("NO_INFORMATION_REQUESTED");
    await this.prisma.client.$transaction(async (tx) => {
      await lockBidderExclusive(tx, actor.userId);
      await tx.bidderRegistration.update({ where: { id }, data: { status: "PENDING", buyerMessage: message } });
      await tx.bidderRegistrationEvent.create({ data: { registrationId: id, houseId: reg.houseId, actorUserId: actor.userId, fromStatus: "INFO_REQUESTED", toStatus: "PENDING", note: message } });
      await this.audit.record({ actorUserId: actor.userId, houseId: reg.houseId, action: "registration.info_provided", targetType: "bidder_registration", targetId: id, requestId }, tx);
    });
    return this.mine(actor, id);
  }

  async withdraw(actor: Actor, id: string, requestId: string | null): Promise<MyRegistrationDto> {
    const reg = await this.prisma.client.bidderRegistration.findFirst({ where: { id, userId: actor.userId }, select: { id: true, status: true, houseId: true } });
    if (!reg) throw notFound("Registration");
    if (!["PENDING", "INFO_REQUESTED", "APPROVED"].includes(reg.status)) throw conflict("CANNOT_WITHDRAW");
    await this.prisma.client.$transaction(async (tx) => {
      await lockBidderExclusive(tx, actor.userId);
      await tx.bidderRegistration.update({ where: { id }, data: { status: "WITHDRAWN" } });
      await tx.bidderRegistrationEvent.create({ data: { registrationId: id, houseId: reg.houseId, actorUserId: actor.userId, fromStatus: reg.status, toStatus: "WITHDRAWN" } });
      await this.audit.record({ actorUserId: actor.userId, houseId: reg.houseId, action: "registration.withdrawn", targetType: "bidder_registration", targetId: id, requestId }, tx);
    });
    return this.mine(actor, id);
  }

  private myRegSelect = {
    id: true,
    status: true,
    biddingLimitMinor: true,
    buyerMessage: true,
    staffMessage: true,
    createdAt: true,
    updatedAt: true,
    auction: { select: { slug: true, title: true, startsAt: true, timezone: true, currency: true } },
    house: { select: { slug: true, name: true } },
  } as const satisfies Prisma.BidderRegistrationSelect;

  private toMine(r: Prisma.BidderRegistrationGetPayload<{ select: ParticipationService["myRegSelect"] }>): MyRegistrationDto {
    return {
      id: r.id,
      status: r.status,
      auction: { slug: r.auction.slug, title: r.auction.title, startsAt: r.auction.startsAt.toISOString(), timezone: r.auction.timezone, currency: r.auction.currency },
      house: r.house,
      biddingLimit: r.biddingLimitMinor === null ? null : money(r.biddingLimitMinor, r.auction.currency),
      buyerMessage: r.buyerMessage,
      staffMessage: r.staffMessage,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async mine(actor: Actor, id: string): Promise<MyRegistrationDto> {
    const r = await this.prisma.client.bidderRegistration.findFirst({ where: { id, userId: actor.userId }, select: this.myRegSelect });
    if (!r) throw notFound("Registration");
    return this.toMine(r);
  }

  async listMine(actor: Actor): Promise<MyRegistrationDto[]> {
    const rows = await this.prisma.client.bidderRegistration.findMany({ where: { userId: actor.userId }, orderBy: { updatedAt: "desc" }, select: this.myRegSelect, take: 200 });
    return rows.map((r) => this.toMine(r));
  }

  async mineForAuction(actor: Actor, houseSlug: string, auctionSlug: string): Promise<{ registrationRequired: boolean; registration: MyRegistrationDto | null }> {
    const a = await this.publicAuction(houseSlug, auctionSlug);
    const r = await this.prisma.client.bidderRegistration.findUnique({ where: { auctionId_userId: { auctionId: a.id, userId: actor.userId } }, select: this.myRegSelect });
    return { registrationRequired: a.registrationRequired, registration: r ? this.toMine(r) : null };
  }

  /* ---------------------------------------------------------------- */
  /* House side                                                        */
  /* ---------------------------------------------------------------- */

  private async toDto(r: Prisma.BidderRegistrationGetPayload<{ select: typeof regSelect }>): Promise<RegistrationDto> {
    const ids = [r.decidedById, ...r.events.map((e) => e.actorUserId)].filter((x): x is string => !!x);
    const users = ids.length ? await this.prisma.client.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
    const name = new Map(users.map((u) => [u.id, u.name]));
    const c = r.auction.currency;
    return {
      id: r.id,
      status: r.status,
      bidder: r.user,
      auction: r.auction,
      biddingLimit: r.biddingLimitMinor === null ? null : money(r.biddingLimitMinor, c),
      perLotLimit: r.perLotLimitMinor === null ? null : money(r.perLotLimitMinor, c),
      buyerMessage: r.buyerMessage,
      staffMessage: r.staffMessage,
      internalNote: r.internalNote,
      decidedBy: r.decidedById && name.get(r.decidedById) ? { name: name.get(r.decidedById)! } : null,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      history: r.events.map((e) => ({
        fromStatus: e.fromStatus,
        toStatus: e.toStatus,
        actorName: e.actorUserId ? (name.get(e.actorUserId) ?? null) : null,
        note: e.note,
        biddingLimit: e.biddingLimitMinor === null ? null : money(e.biddingLimitMinor, c),
        occurredAt: e.occurredAt.toISOString(),
      })),
    };
  }

  async list(house: HouseContext, q: { status?: RegistrationStatus; auction?: string; q?: string | null; page: number; pageSize: number }): Promise<PageDto<RegistrationDto>> {
    const where: Prisma.BidderRegistrationWhereInput = {
      houseId: house.id,
      ...(q.status ? { status: q.status } : {}),
      ...(q.auction ? { auction: { slug: q.auction } } : {}),
      ...(q.q ? { user: { OR: [{ email: { contains: q.q, mode: "insensitive" } }, { name: { contains: q.q, mode: "insensitive" } }] } } : {}),
    };
    const [total, rows] = await this.prisma.client.$transaction([
      this.prisma.client.bidderRegistration.count({ where }),
      this.prisma.client.bidderRegistration.findMany({ where, orderBy: [{ updatedAt: "desc" }, { id: "asc" }], ...skipTake(q.page, q.pageSize), select: regSelect }),
    ]);
    return toPage(await Promise.all(rows.map((r) => this.toDto(r))), total, q.page, q.pageSize);
  }

  async get(house: HouseContext, id: string): Promise<RegistrationDto> {
    const r = await this.prisma.client.bidderRegistration.findFirst({ where: { id, houseId: house.id }, select: regSelect });
    if (!r) throw notFound("Registration");
    return this.toDto(r);
  }

  async decide(house: HouseContext, actor: Actor, id: string, d: RegistrationDecisionDto, requestId: string | null): Promise<RegistrationDto> {
    const reg = await this.prisma.client.bidderRegistration.findFirst({
      where: { id, houseId: house.id },
      select: { id: true, status: true, userId: true, biddingLimitMinor: true, perLotLimitMinor: true, user: { select: { email: true } }, auction: { select: { title: true, slug: true, currency: true } } },
    });
    if (!reg) throw notFound("Registration");
    if (reg.userId === actor.userId) throw forbidden("CANNOT_DECIDE_OWN_REGISTRATION");
    const rule = DECISIONS[d.action];
    if (!rule.from.includes(reg.status)) throw conflict(`INVALID_TRANSITION_${reg.status}_${d.action.toUpperCase()}`);
    if (d.action === "request_info" && !d.staffMessage) throw invalid("staffMessage", "REQUIRED");
    if (d.action === "set_limit" && d.biddingLimitMinor === undefined && d.perLotLimitMinor === undefined) throw invalid("biddingLimitMinor", "REQUIRED");

    const to = rule.to ?? reg.status;
    let limit = d.biddingLimitMinor !== undefined ? (d.biddingLimitMinor === null ? null : BigInt(d.biddingLimitMinor)) : reg.biddingLimitMinor;
    // Phase 04.5 house default: an approval without an explicit limit, for a registration that has
    // none, receives the house default bidding limit when it is configured in the auction's currency.
    let defaultLimitApplied = false;
    if (d.action === "approve" && d.biddingLimitMinor === undefined && limit === null) {
      const def = await this.settings.house<{ amountMinor: string; currency: string } | null>(house.id, "bidders.defaultBiddingLimit");
      if (def && def.currency === reg.auction.currency) {
        limit = BigInt(def.amountMinor);
        defaultLimitApplied = true;
      }
    }
    const perLot = d.perLotLimitMinor !== undefined ? (d.perLotLimitMinor === null ? null : BigInt(d.perLotLimitMinor)) : reg.perLotLimitMinor;
    await this.prisma.client.$transaction(async (tx) => {
      // Package 03: serialises with bid commands evaluating this bidder (fair exclusive lock), so a
      // suspension/revocation/limit change applies to every command ordered after it.
      await lockBidderExclusive(tx, reg.userId);
      await tx.bidderRegistration.update({
        where: { id: reg.id },
        data: {
          status: to,
          biddingLimitMinor: limit,
          perLotLimitMinor: perLot,
          ...(d.staffMessage !== undefined ? { staffMessage: d.staffMessage } : {}),
          ...(d.internalNote !== undefined ? { internalNote: d.internalNote } : {}),
          decidedById: actor.userId,
          decidedAt: new Date(),
        },
      });
      await tx.bidderRegistrationEvent.create({ data: { registrationId: reg.id, houseId: house.id, actorUserId: actor.userId, fromStatus: reg.status, toStatus: to, biddingLimitMinor: limit, perLotLimitMinor: perLot, note: d.staffMessage ?? null } });
      await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: `registration.${d.action}`, targetType: "bidder_registration", targetId: reg.id, requestId, metadata: { from: reg.status, to, limitChanged: limit !== reg.biddingLimitMinor, perLotLimitChanged: perLot !== reg.perLotLimitMinor, defaultLimitApplied } }, tx);
    });
    // Phase 04.5: the house can turn bidder decision emails off (notifications.bidderRegistrationUpdates).
    if (to !== reg.status && (await this.settings.house<boolean>(house.id, "notifications.bidderRegistrationUpdates"))) {
      const [he, en] = STATUS_TEXT[to];
      const fromName = await this.settings.senderName(house.id);
      await this.mail
        .send({ to: reg.user.email, ...mailTemplates.registrationUpdate(reg.auction.title, he, en, `${this.config.publicWebUrl}/he/account/registrations`, to === "INFO_REQUESTED" || to === "DECLINED" ? (d.staffMessage ?? null) : null), fromName })
        .catch(() => undefined);
    }
    return this.get(house, reg.id);
  }

  /**
   * Phase 04.5: optional staff notification of a new registration request, sent to the house's
   * configured notification address. Failures never affect the registration itself.
   */
  private async notifyStaff(houseId: string, auctionTitle: string, bidderName: string): Promise<void> {
    try {
      const eff = await this.settings.houseEffective(houseId);
      const enabled = eff.get("notifications.staffOnNewRegistration")!.value === true;
      const to = eff.get("notifications.staffEmail")!.value as string | null;
      if (!enabled || !to) return;
      const house = await this.prisma.client.auctionHouse.findUniqueOrThrow({ where: { id: houseId }, select: { slug: true } });
      const fromName = eff.get("notifications.senderName")!.value as string | null;
      await this.mail.send({ to, ...mailTemplates.staffRegistrationReceived(auctionTitle, bidderName, `${this.config.publicWebUrl}/he/manage/${house.slug}/bidders`), fromName });
    } catch (error) {
      this.logger.event("warn", "staff_notification_failed", { error: error instanceof Error ? error.message : String(error) });
    }
  }

  /**
   * Phase 03 interface: whether `userId` may bid in `auctionId`, and the limit. The bidding
   * service must call this inside its own transaction before accepting a bid.
   */
  async getEligibility(userId: string, auctionId: string, tx?: Prisma.TransactionClient): Promise<ParticipationEligibilityDto> {
    const db = tx ?? this.prisma.client;
    const auction = await db.auction.findUnique({ where: { id: auctionId }, select: { registrationRequired: true, currency: true } });
    if (!auction) return { eligible: false, status: "NOT_REGISTERED", biddingLimit: null };
    const reg = await db.bidderRegistration.findUnique({ where: { auctionId_userId: { auctionId, userId } }, select: { status: true, biddingLimitMinor: true } });
    if (!auction.registrationRequired) return { eligible: true, status: reg?.status ?? "NOT_REQUIRED", biddingLimit: reg?.biddingLimitMinor ? money(reg.biddingLimitMinor, auction.currency) : null };
    if (!reg) return { eligible: false, status: "NOT_REGISTERED", biddingLimit: null };
    return { eligible: reg.status === "APPROVED", status: reg.status, biddingLimit: reg.biddingLimitMinor === null ? null : money(reg.biddingLimitMinor, auction.currency) };
  }
}
