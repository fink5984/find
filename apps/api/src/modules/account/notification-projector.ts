import { Injectable } from "@nestjs/common";
import type { MoneyDto, NotificationType } from "@find/contracts";
import type { Prisma } from "@find/db";
import { JsonLogger } from "../../common/logger.js";
import { PrismaService } from "../../database/prisma.service.js";
import { publicLotWhere } from "../catalog/visibility.js";
import { NotificationsService, type NotifyInput } from "./notifications.service.js";

type Tx = Prisma.TransactionClient;

const ENGINE_TYPES = ["BidAccepted", "LeadingBidderChanged", "AwardCreated", "AuctionStarted", "AuctionCancelled", "LotOpened"] as const;
const BATCH = 300;
/** How many catalogue positions ahead of the open lot count as "coming up" for favourites. */
const SOON_WINDOW = 3;

/**
 * Turns real, committed events into notifications (Phase 04.6).
 *
 * Each source is an append-only table read through a durable cursor (notification_cursor). One
 * transaction per batch: lock the cursor row (FOR UPDATE — concurrent API instances serialise),
 * read the next events in (occurred_at, id) order, insert notifications (unique per user and
 * dedupe key), advance the cursor, commit. A crash before commit replays the batch; inserts are
 * idempotent, so nothing is lost or duplicated. On first start a cursor begins "now" — history is
 * never replayed into notifications.
 *
 * Sources: auction_event (engine), bidder_registration_event (approvals),
 * auction_publication_event (new auctions of followed houses).
 */
@Injectable()
export class NotificationProjector {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly logger: JsonLogger,
  ) {}

  /** Runs every source until caught up (bounded). Returns notifications created. */
  async runOnce(maxBatches = 20): Promise<number> {
    let created = 0;
    for (const source of [this.engineBatch, this.registrationBatch, this.publicationBatch, this.rescheduleBatch]) {
      for (let i = 0; i < maxBatches; i++) {
        const r = await source.call(this);
        created += r.created;
        if (r.processed < BATCH) break;
      }
    }
    if (created) this.logger.event("info", "notifications_projected", { created });
    return created;
  }

  private async cursor(tx: Tx, name: string): Promise<{ lastAt: Date; lastId: string | null } | null> {
    await tx.$executeRaw`INSERT INTO notification_cursor (name, last_at, last_id, updated_at) VALUES (${name}, now(), NULL, now()) ON CONFLICT (name) DO NOTHING`;
    const rows = await tx.$queryRaw<{ last_at: Date; last_id: string | null }[]>`SELECT last_at, last_id FROM notification_cursor WHERE name = ${name} FOR UPDATE`;
    const r = rows[0];
    return r ? { lastAt: r.last_at, lastId: r.last_id } : null;
  }

  private async advance(tx: Tx, name: string, last: { occurredAt: Date; id: string }): Promise<void> {
    await tx.$executeRaw`UPDATE notification_cursor SET last_at = ${last.occurredAt}, last_id = ${last.id}::uuid, updated_at = now() WHERE name = ${name}`;
  }

  private after(c: { lastAt: Date; lastId: string | null }) {
    return c.lastId ? { OR: [{ occurredAt: { gt: c.lastAt } }, { occurredAt: c.lastAt, id: { gt: c.lastId } }] } : { occurredAt: { gt: c.lastAt } };
  }

  /* ---------------------------- engine ---------------------------- */

  private engineBatch(): Promise<{ processed: number; created: number }> {
    return this.prisma.client.$transaction(async (tx) => {
      const c = await this.cursor(tx, "auction_events");
      if (!c) return { processed: 0, created: 0 };
      const events = await tx.auctionEvent.findMany({
        where: { ...this.after(c), eventType: { in: [...ENGINE_TYPES] } },
        orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
        take: BATCH,
        select: { id: true, eventType: true, occurredAt: true, sequence: true, auctionId: true, houseId: true, lotId: true, subjectBidderId: true, publicPayload: true, privatePayload: true },
      });
      if (!events.length) return { processed: 0, created: 0 };
      const items: NotifyInput[] = [];
      const ctx = await this.context(tx, events);
      for (const e of events) items.push(...(await this.fromEngineEvent(tx, e, ctx)));
      const created = await this.notifications.notify(items, tx);
      await this.advance(tx, "auction_events", events[events.length - 1]!);
      return { processed: events.length, created };
    }, { timeout: 30_000 });
  }

  /** Titles and house names, loaded once per batch. Historical / sandbox auctions are excluded. */
  private async context(tx: Tx, events: { auctionId: string; lotId: string | null }[]) {
    const auctionIds = [...new Set(events.map((e) => e.auctionId))];
    const lotIds = [...new Set(events.map((e) => e.lotId).filter((x): x is string => !!x))];
    const [auctions, lots] = await Promise.all([
      tx.auction.findMany({ where: { id: { in: auctionIds } }, select: { id: true, title: true, isSandbox: true, isExternalHistorical: true, house: { select: { name: true } } } }),
      tx.lot.findMany({ where: { id: { in: lotIds } }, select: { id: true, title: true, lotNumber: true, sortOrder: true } }),
    ]);
    return { auctions: new Map(auctions.map((a) => [a.id, a])), lots: new Map(lots.map((l) => [l.id, l])) };
  }

  private async fromEngineEvent(
    tx: Tx,
    e: { id: string; eventType: string; sequence: bigint; auctionId: string; houseId: string; lotId: string | null; subjectBidderId: string | null; publicPayload: Prisma.JsonValue; privatePayload: Prisma.JsonValue },
    ctx: Awaited<ReturnType<NotificationProjector["context"]>>,
  ): Promise<NotifyInput[]> {
    const a = ctx.auctions.get(e.auctionId);
    if (!a || a.isExternalHistorical) return [];
    const l = e.lotId ? ctx.lots.get(e.lotId) : undefined;
    const pub = (e.publicPayload ?? {}) as { amount?: MoneyDto; lot?: { currentPrice?: MoneyDto | null } };
    const priv = (e.privatePayload ?? {}) as { leaderBidderId?: string | null; previousLeaderBidderId?: string | null; winnerBidderId?: string; hammerMinor?: string; awardId?: string };
    const base = { houseId: e.houseId, auctionId: e.auctionId, lotId: e.lotId };
    const data = { auctionTitle: a.title, houseName: a.house.name, ...(l ? { lotTitle: l.title, lotNumber: l.lotNumber } : {}) };
    const one = (userId: string | null | undefined, type: NotificationType, key: string, extra: Record<string, unknown> = {}): NotifyInput[] =>
      userId ? [{ ...base, userId, type, dedupeKey: key, data: { ...data, ...extra } }] : [];

    switch (e.eventType) {
      case "BidAccepted":
        return one(e.subjectBidderId, "BID_ACCEPTED", `bid:${e.id}`, pub.amount ? { amount: pub.amount } : {});
      case "LeadingBidderChanged": {
        const price = pub.lot?.currentPrice ?? undefined;
        const out = one(priv.previousLeaderBidderId, "OUTBID", `outbid:${e.id}`, price ? { amount: price } : {});

        // "Leading again" only for a bidder who had been outbid on this lot before.
        let again: NotifyInput[] = [];
        if (priv.leaderBidderId && e.lotId) {
          // Deterministic and replay-safe: decided from the lot's own event history before this event.
          const prior = await tx.$queryRaw<{ n: bigint }[]>`
            SELECT count(*) AS n FROM auction_event
             WHERE lot_id = ${e.lotId}::uuid AND event_type = 'LeadingBidderChanged' AND sequence < ${e.sequence}
               AND private_payload->>'previousLeaderBidderId' = ${priv.leaderBidderId}`;
          const wasOutbid = Number(prior[0]?.n ?? 0n) > 0;
          if (wasOutbid) again = one(priv.leaderBidderId, "LEADING_AGAIN", `lead:${e.id}`, price ? { amount: price } : {});
        }
        return [...out, ...again];
      }
      case "AwardCreated":
        return one(priv.winnerBidderId, "LOT_WON", `won:${e.lotId}:${priv.awardId ?? e.id}`, priv.hammerMinor ? { amount: { amountMinor: priv.hammerMinor, currency: (pub.lot?.currentPrice?.currency ?? (await this.currency(tx, e.auctionId))) } } : {});
      case "AuctionStarted":
      case "AuctionCancelled": {
        const users = await this.audience(tx, e.auctionId);
        const type: NotificationType = e.eventType === "AuctionStarted" ? "AUCTION_STARTED" : "AUCTION_CANCELLED";
        return users.map((userId) => ({ ...base, lotId: null, userId, type, dedupeKey: `${type === "AUCTION_STARTED" ? "started" : "cancelled"}:${e.auctionId}`, data: { auctionTitle: a.title, houseName: a.house.name } }));
      }
      case "LotOpened": {
        if (!l) return [];
        const soon = await tx.favoriteLot.findMany({
          where: { lot: { auctionId: e.auctionId, sortOrder: { gte: l.sortOrder, lte: l.sortOrder + SOON_WINDOW } } },
          select: { userId: true, lot: { select: { id: true, title: true, lotNumber: true } } },
        });
        return soon.map((f) => ({ houseId: e.houseId, auctionId: e.auctionId, lotId: f.lot.id, userId: f.userId, type: "FAVORITE_LOT_SOON" as const, dedupeKey: `soon:${f.lot.id}`, data: { auctionTitle: a.title, houseName: a.house.name, lotTitle: f.lot.title, lotNumber: f.lot.lotNumber } }));
      }
      default:
        return [];
    }
  }

  private async currency(tx: Tx, auctionId: string): Promise<string> {
    return (await tx.auction.findUniqueOrThrow({ where: { id: auctionId }, select: { currency: true } })).currency;
  }

  /** Users following an auction: approved bidders, reminder holders and favouriters of its lots. */
  private async audience(tx: Tx, auctionId: string): Promise<string[]> {
    const [regs, reminders, favs] = await Promise.all([
      tx.bidderRegistration.findMany({ where: { auctionId, status: "APPROVED" }, select: { userId: true } }),
      tx.auctionReminder.findMany({ where: { auctionId }, select: { userId: true } }),
      tx.favoriteLot.findMany({ where: { lot: { auctionId } }, select: { userId: true }, distinct: ["userId"] }),
    ]);
    return [...new Set([...regs, ...reminders, ...favs].map((r) => r.userId))];
  }

  /* ---------------------- registration decisions ---------------------- */

  private registrationBatch(): Promise<{ processed: number; created: number }> {
    return this.prisma.client.$transaction(async (tx) => {
      const c = await this.cursor(tx, "registration_events");
      if (!c) return { processed: 0, created: 0 };
      const events = await tx.bidderRegistrationEvent.findMany({
        where: { ...this.after(c), toStatus: { in: ["APPROVED", "DECLINED", "INFO_REQUESTED", "SUSPENDED", "REVOKED"] } },
        orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
        take: BATCH,
        select: { id: true, occurredAt: true, toStatus: true, houseId: true, registration: { select: { userId: true, auctionId: true, auction: { select: { title: true, house: { select: { name: true } } } } } } },
      });
      if (!events.length) return { processed: 0, created: 0 };
      const items: NotifyInput[] = events.map((e) => ({
        userId: e.registration.userId,
        type: e.toStatus === "APPROVED" ? "REGISTRATION_APPROVED" : e.toStatus === "DECLINED" ? "REGISTRATION_DECLINED" : "REGISTRATION_UPDATED",
        dedupeKey: `reg:${e.id}`,
        houseId: e.houseId,
        auctionId: e.registration.auctionId,
        data: { auctionTitle: e.registration.auction.title, houseName: e.registration.auction.house.name },
      }));
      const created = await this.notifications.notify(items, tx);
      await this.advance(tx, "registration_events", events[events.length - 1]!);
      return { processed: events.length, created };
    });
  }

  /* -------------------- new auctions of followed houses -------------------- */

  private publicationBatch(): Promise<{ processed: number; created: number }> {
    return this.prisma.client.$transaction(async (tx) => {
      const c = await this.cursor(tx, "publication_events");
      if (!c) return { processed: 0, created: 0 };
      const events = await tx.auctionPublicationEvent.findMany({
        where: { ...this.after(c), toStatus: "PUBLISHED" },
        orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
        take: BATCH,
        select: { id: true, occurredAt: true, auctionId: true, houseId: true, auction: { select: { title: true, isSandbox: true, isExternalHistorical: true, house: { select: { name: true } } } } },
      });
      if (!events.length) return { processed: 0, created: 0 };
      const items: NotifyInput[] = [];
      for (const e of events) {
        if (e.auction.isSandbox || e.auction.isExternalHistorical) continue;
        const followers = await tx.houseFollow.findMany({ where: { houseId: e.houseId, notifyNewAuctions: true }, select: { userId: true } });
        for (const f of followers) {
          items.push({ userId: f.userId, type: "FOLLOWED_HOUSE_NEW_AUCTION", dedupeKey: `newauction:${e.auctionId}`, houseId: e.houseId, auctionId: e.auctionId, data: { auctionTitle: e.auction.title, houseName: e.auction.house.name } });
        }
      }
      const created = await this.notifications.notify(items, tx);
      await this.advance(tx, "publication_events", events[events.length - 1]!);
      return { processed: events.length, created };
    });
  }

  /* --------------------------- rescheduled sales --------------------------- */

  private rescheduleBatch(): Promise<{ processed: number; created: number }> {
    return this.prisma.client.$transaction(async (tx) => {
      const c = await this.cursor(tx, "reschedule_events");
      if (!c) return { processed: 0, created: 0 };
      const events = await tx.auditEvent.findMany({ where: { ...this.after(c), action: "auction.rescheduled" }, orderBy: [{ occurredAt: "asc" }, { id: "asc" }], take: BATCH, select: { id: true, occurredAt: true, targetId: true } });
      if (!events.length) return { processed: 0, created: 0 };
      const items: NotifyInput[] = [];
      for (const e of events) {
        if (!e.targetId) continue;
        const a = await tx.auction.findUnique({ where: { id: e.targetId }, select: { id: true, houseId: true, title: true, startsAt: true, publicationStatus: true, isSandbox: true, isExternalHistorical: true, house: { select: { name: true } } } });
        if (!a || a.publicationStatus !== "PUBLISHED" || a.isSandbox || a.isExternalHistorical) continue;
        for (const userId of await this.audience(tx, a.id)) {
          items.push({ userId, type: "AUCTION_POSTPONED", dedupeKey: `postponed:${a.id}:${a.startsAt.toISOString()}`, houseId: a.houseId, auctionId: a.id, data: { auctionTitle: a.title, houseName: a.house.name, startsAt: a.startsAt.toISOString() } });
        }
      }
      const created = await this.notifications.notify(items, tx);
      await this.advance(tx, "reschedule_events", events[events.length - 1]!);
      return { processed: events.length, created };
    });
  }

  /* ----------------------------- scheduled ----------------------------- */

  /**
   * "Starting soon" reminders: sales starting within the next hour notify reminder holders and
   * approved bidders once per scheduled start (a rescheduled sale reminds again).
   */
  async startingSoon(now = new Date()): Promise<number> {
    const soon = new Date(now.getTime() + 60 * 60_000);
    const auctions = await this.prisma.client.auction.findMany({
      where: { publicationStatus: "PUBLISHED", isSandbox: false, isExternalHistorical: false, runState: { in: ["UPCOMING", "PRE_BIDDING"] }, startsAt: { gt: now, lte: soon } },
      select: { id: true, houseId: true, title: true, startsAt: true, house: { select: { name: true } } },
    });
    let created = 0;
    for (const a of auctions) {
      const [rem, regs] = await Promise.all([
        this.prisma.client.auctionReminder.findMany({ where: { auctionId: a.id }, select: { userId: true } }),
        this.prisma.client.bidderRegistration.findMany({ where: { auctionId: a.id, status: "APPROVED" }, select: { userId: true } }),
      ]);
      const users = [...new Set([...rem, ...regs].map((r) => r.userId))];
      created += await this.notifications.notify(users.map((userId) => ({ userId, type: "AUCTION_STARTING_SOON", dedupeKey: `startsoon:${a.id}:${a.startsAt.toISOString()}`, houseId: a.houseId, auctionId: a.id, data: { auctionTitle: a.title, houseName: a.house.name, startsAt: a.startsAt.toISOString() } })));
      await this.prisma.client.auctionReminder.updateMany({ where: { auctionId: a.id, notifiedAt: null }, data: { notifiedAt: now } });
    }
    return created;
  }

  /**
   * Saved-search alerts: lots published since the last check that match the stored criteria.
   * The first check only sets the baseline (no backlog of old matches). At most every 15 minutes.
   */
  async savedSearches(now = new Date(), limit = 200): Promise<number> {
    const due = await this.prisma.client.savedSearch.findMany({
      where: { alertsEnabled: true, OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: new Date(now.getTime() - 15 * 60_000) } }] },
      orderBy: { lastCheckedAt: { sort: "asc", nulls: "first" } },
      take: limit,
      select: { id: true, userId: true, name: true, criteria: true, lastCheckedAt: true },
    });
    let created = 0;
    for (const s of due) {
      if (s.lastCheckedAt) {
        const where = savedSearchWhere(s.criteria as Record<string, unknown>, s.lastCheckedAt, now);
        const count = await this.prisma.client.lot.count({ where });
        if (count > 0) {
          created += await this.notifications.notify([{ userId: s.userId, type: "SAVED_SEARCH_MATCH", dedupeKey: `search:${s.id}:${now.toISOString()}`, data: { searchName: s.name, matchCount: count } }]);
        }
      }
      await this.prisma.client.savedSearch.update({ where: { id: s.id }, data: { lastCheckedAt: now } });
    }
    return created;
  }
}

/** Builds the (public-only) lot filter of a saved search for lots published in (from, to]. */
export function savedSearchWhere(c: Record<string, unknown>, from: Date, to: Date): Prisma.LotWhereInput {
  const and: Prisma.LotWhereInput[] = [publicLotWhere, { publishedAt: { gt: from, lte: to } }];
  if (typeof c.category === "string") and.push({ category: { slug: c.category } });
  if (typeof c.house === "string") and.push({ house: { slug: c.house } });
  if (typeof c.q === "string" && c.q.trim()) {
    const q = c.q.trim().replace(/[\\%_]/g, (x) => `\\${x}`);
    and.push({ OR: [{ title: { contains: q, mode: "insensitive" } }, { description: { contains: q, mode: "insensitive" } }, { lotNumber: c.q.trim().toUpperCase() }] });
  }
  if (typeof c.currency === "string" && /^[A-Z]{3}$/.test(c.currency)) {
    and.push({ auction: { currency: c.currency } });
    const range: { gte?: bigint; lte?: bigint } = {};
    if (typeof c.minPrice === "string" && /^\d{1,13}$/.test(c.minPrice)) range.gte = BigInt(c.minPrice) * 100n;
    if (typeof c.maxPrice === "string" && /^\d{1,13}$/.test(c.maxPrice)) range.lte = BigInt(c.maxPrice) * 100n;
    if (range.gte !== undefined || range.lte !== undefined) and.push({ startingPriceMinor: range });
  }
  return { AND: and };
}
