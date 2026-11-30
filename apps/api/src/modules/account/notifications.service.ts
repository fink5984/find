import { Inject, Injectable } from "@nestjs/common";
import {
  NOTIFICATION_EMAIL_DEFAULTS,
  NOTIFICATION_GROUPS,
  NOTIFICATION_TYPES,
  type MoneyDto,
  type NotificationDto,
  type NotificationPreferencesDto,
  type NotificationType,
  type PageDto,
} from "@find/contracts";
import { Prisma } from "@find/db";
import { notFound } from "../../common/errors.js";
import { JsonLogger } from "../../common/logger.js";
import { skipTake, toPage } from "../../common/pagination.js";
import { APP_CONFIG, type AppConfig } from "../../config/app-config.js";
import { PrismaService } from "../../database/prisma.service.js";
import { MailService } from "../mail/mail.service.js";
import { publicLotWhere, publicAuctionWhere } from "../catalog/visibility.js";

type Db = Prisma.TransactionClient | PrismaService["client"];

export interface NotifyInput {
  userId: string;
  type: NotificationType;
  /** Stable key: the same real event can never notify the same user twice. */
  dedupeKey: string;
  houseId?: string | null;
  auctionId?: string | null;
  lotId?: string | null;
  data?: NotificationDto["data"];
}

const EMAIL_MAX_ATTEMPTS = 5;
const EMAIL_LEASE_MS = 5 * 60_000;

/**
 * Central notification service (Phase 04.6). Every notification originates from a real system
 * event (engine events, registration decisions, publications, scheduled reminders, saved-search
 * matches); see NotificationProjector. In-app rows double as the email queue, so a notification and
 * its email are recorded atomically and delivered at-least-once by the email job, deduplicated by
 * (user, dedupe_key). Push / WhatsApp / SMS can be added as further channels on the same rows.
 */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly logger: JsonLogger,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Records notifications honouring each user's preferences. Duplicates are ignored. Returns rows created. */
  async notify(items: NotifyInput[], db: Db = this.prisma.client): Promise<number> {
    if (!items.length) return 0;
    const userIds = [...new Set(items.map((i) => i.userId))];
    const [prefs, users] = await Promise.all([
      db.notificationPreference.findMany({ where: { userId: { in: userIds } }, select: { userId: true, types: true } }),
      db.user.findMany({ where: { id: { in: userIds }, status: "ACTIVE" }, select: { id: true } }),
    ]);
    const active = new Set(users.map((u) => u.id));
    const prefBy = new Map(prefs.map((p) => [p.userId, (p.types ?? {}) as Partial<Record<NotificationType, { inApp?: boolean; email?: boolean }>>]));
    const now = new Date();
    const rows: Prisma.NotificationCreateManyInput[] = [];
    for (const i of items) {
      if (!active.has(i.userId)) continue;
      const choice = prefBy.get(i.userId)?.[i.type];
      const inApp = choice?.inApp ?? true;
      const email = choice?.email ?? NOTIFICATION_EMAIL_DEFAULTS[i.type];
      if (!inApp && !email) continue;
      rows.push({
        userId: i.userId,
        type: i.type,
        dedupeKey: i.dedupeKey.slice(0, 200),
        houseId: i.houseId ?? null,
        auctionId: i.auctionId ?? null,
        lotId: i.lotId ?? null,
        data: (i.data ?? {}) as Prisma.InputJsonValue,
        // In-app off but email on: kept in history as already read (no unread badge).
        readAt: inApp ? null : now,
        emailStatus: email ? "PENDING" : "NONE",
        emailNextAt: email ? now : null,
      });
    }
    if (!rows.length) return 0;
    const r = await db.notification.createMany({ data: rows, skipDuplicates: true });
    return r.count;
  }

  async list(userId: string, q: { page: number; pageSize: number; group?: keyof typeof NOTIFICATION_GROUPS; unread?: boolean }): Promise<PageDto<NotificationDto>> {
    const where: Prisma.NotificationWhereInput = {
      userId,
      ...(q.group ? { type: { in: [...NOTIFICATION_GROUPS[q.group]] } } : {}),
      ...(q.unread ? { readAt: null } : {}),
    };
    const [total, rows] = await this.prisma.client.$transaction([
      this.prisma.client.notification.count({ where }),
      this.prisma.client.notification.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        ...skipTake(q.page, q.pageSize),
        select: {
          id: true,
          type: true,
          data: true,
          readAt: true,
          createdAt: true,
          house: { select: { slug: true } },
          auction: { select: { id: true, slug: true } },
          lot: { select: { id: true, lotNumber: true } },
        },
      }),
    ]);
    // Availability: the target must still be publicly visible (never leak a withdrawn draft).
    const auctionIds = rows.map((r) => r.auction?.id).filter((x): x is string => !!x);
    const lotIds = rows.map((r) => r.lot?.id).filter((x): x is string => !!x);
    const [visibleAuctions, visibleLots] = await Promise.all([
      auctionIds.length ? this.prisma.client.auction.findMany({ where: { AND: [publicAuctionWhere, { id: { in: auctionIds } }] }, select: { id: true } }) : [],
      lotIds.length ? this.prisma.client.lot.findMany({ where: { AND: [publicLotWhere, { id: { in: lotIds } }] }, select: { id: true } }) : [],
    ]);
    const okA = new Set(visibleAuctions.map((a) => a.id));
    const okL = new Set(visibleLots.map((l) => l.id));
    return toPage(
      rows.map((r) => {
        const available = r.lot ? okL.has(r.lot.id) : r.auction ? okA.has(r.auction.id) : true;
        return {
          id: r.id,
          type: r.type as NotificationType,
          createdAt: r.createdAt.toISOString(),
          readAt: r.readAt?.toISOString() ?? null,
          data: (r.data ?? {}) as NotificationDto["data"],
          target: {
            houseSlug: available ? (r.house?.slug ?? null) : null,
            auctionSlug: available ? (r.auction?.slug ?? null) : null,
            lotNumber: available ? (r.lot?.lotNumber ?? null) : null,
            available,
          },
        };
      }),
      total,
      q.page,
      q.pageSize,
    );
  }

  unreadCount(userId: string): Promise<number> {
    return this.prisma.client.notification.count({ where: { userId, readAt: null } });
  }

  async markRead(userId: string, id: string): Promise<void> {
    const r = await this.prisma.client.notification.updateMany({ where: { id, userId, readAt: null }, data: { readAt: new Date() } });
    if (r.count === 0 && !(await this.prisma.client.notification.findFirst({ where: { id, userId }, select: { id: true } }))) throw notFound("Notification");
  }

  async markAllRead(userId: string): Promise<number> {
    const r = await this.prisma.client.notification.updateMany({ where: { userId, readAt: null }, data: { readAt: new Date() } });
    return r.count;
  }

  async preferences(userId: string): Promise<NotificationPreferencesDto> {
    const row = await this.prisma.client.notificationPreference.findUnique({ where: { userId } });
    const stored = (row?.types ?? {}) as Partial<Record<NotificationType, { inApp?: boolean; email?: boolean }>>;
    const types = Object.fromEntries(NOTIFICATION_TYPES.map((t) => [t, { inApp: stored[t]?.inApp ?? true, email: stored[t]?.email ?? NOTIFICATION_EMAIL_DEFAULTS[t] }])) as NotificationPreferencesDto["types"];
    return { types, liveSounds: row?.liveSounds ?? true, marketing: row?.marketing ?? false, updatedAt: row?.updatedAt.toISOString() ?? null };
  }

  async updatePreferences(userId: string, input: { types?: Partial<Record<NotificationType, { inApp?: boolean; email?: boolean }>>; liveSounds?: boolean; marketing?: boolean }): Promise<NotificationPreferencesDto> {
    const current = await this.preferences(userId);
    const types = { ...current.types };
    for (const [k, v] of Object.entries(input.types ?? {})) {
      if (!(NOTIFICATION_TYPES as readonly string[]).includes(k) || !v) continue;
      const t = k as NotificationType;
      types[t] = { inApp: typeof v.inApp === "boolean" ? v.inApp : types[t].inApp, email: typeof v.email === "boolean" ? v.email : types[t].email };
    }
    const data = { types: types as unknown as Prisma.InputJsonValue, liveSounds: input.liveSounds ?? current.liveSounds, marketing: input.marketing ?? current.marketing };
    await this.prisma.client.notificationPreference.upsert({ where: { userId }, create: { userId, ...data }, update: data });
    return this.preferences(userId);
  }

  /**
   * Email delivery job: claims due PENDING rows (lease by pushing email_next_at forward, with
   * SKIP LOCKED so concurrent workers never claim the same row), sends outside the transaction, then
   * records SENT or schedules a retry with exponential backoff (FAILED after 5 attempts).
   */
  async deliverEmails(limit = 50): Promise<{ sent: number; failed: number; skipped: number }> {
    const claimed = await this.prisma.client.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM notification WHERE email_status = 'PENDING' AND email_next_at <= now()
         ORDER BY email_next_at LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
      if (!rows.length) return [];
      const ids = rows.map((r) => r.id);
      await tx.$executeRaw`UPDATE notification SET email_next_at = now() + make_interval(secs => ${EMAIL_LEASE_MS / 1000}) WHERE id = ANY(${ids}::uuid[])`;
      return tx.notification.findMany({
        where: { id: { in: ids } },
        select: { id: true, type: true, data: true, emailAttempts: true, user: { select: { email: true, status: true, preferredLocale: true } }, house: { select: { slug: true } }, auction: { select: { slug: true } }, lot: { select: { lotNumber: true } } },
      });
    });
    let sent = 0;
    let failed = 0;
    let skipped = 0;
    for (const n of claimed) {
      if (n.user.status !== "ACTIVE") {
        await this.prisma.client.notification.update({ where: { id: n.id }, data: { emailStatus: "SKIPPED", emailNextAt: null } });
        skipped++;
        continue;
      }
      try {
        const msg = notificationEmail(n.type as NotificationType, (n.data ?? {}) as NotificationDto["data"], this.link(n.house?.slug, n.auction?.slug, n.lot?.lotNumber));
        await this.mail.send({ to: n.user.email, template: "notification", subject: msg.subject, text: msg.text });
        await this.prisma.client.notification.update({ where: { id: n.id }, data: { emailStatus: "SENT", emailNextAt: null, emailError: null, emailAttempts: { increment: 1 } } });
        sent++;
      } catch (error) {
        const attempts = n.emailAttempts + 1;
        const final = attempts >= EMAIL_MAX_ATTEMPTS;
        await this.prisma.client.notification.update({
          where: { id: n.id },
          data: { emailAttempts: attempts, emailStatus: final ? "FAILED" : "PENDING", emailNextAt: final ? null : new Date(Date.now() + Math.min(2 ** attempts * 60_000, 6 * 3600_000)), emailError: (error instanceof Error ? error.message : "send failed").slice(0, 300) },
        });
        failed++;
      }
    }
    if (sent || failed) this.logger.event("info", "notification_emails", { sent, failed, skipped });
    return { sent, failed, skipped };
  }

  private link(house?: string | null, auction?: string | null, lot?: string | null): string {
    const base = this.config.publicWebUrl;
    if (house && auction && lot) return `${base}/he/houses/${encodeURIComponent(house)}/auctions/${encodeURIComponent(auction)}/lots/${encodeURIComponent(lot)}`;
    if (house && auction) return `${base}/he/houses/${encodeURIComponent(house)}/auctions/${encodeURIComponent(auction)}`;
    if (house) return `${base}/he/houses/${encodeURIComponent(house)}`;
    return `${base}/he/account/notifications`;
  }
}

function amountText(m: MoneyDto | undefined): string {
  if (!m) return "";
  const minor = BigInt(m.amountMinor);
  const whole = minor / 100n;
  const frac = minor % 100n;
  return `${whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac ? `.${frac.toString().padStart(2, "0")}` : ""} ${m.currency}`;
}

/** Bilingual plain-text email for a notification (no HTML, no tracking). */
export function notificationEmail(type: NotificationType, d: NotificationDto["data"], url: string): { subject: string; text: string } {
  const lot = d.lotNumber ? ` (${d.lotNumber}) ${d.lotTitle ?? ""}`.trimEnd() : "";
  const amt = amountText(d.amount);
  const lines: Record<NotificationType, [string, string, string, string]> = {
    BID_ACCEPTED: ["ההצעה שלך התקבלה", `ההצעה שלך${amt ? ` בסך ${amt}` : ""} לפריט${lot} התקבלה.`, "Your bid was accepted", `Your bid${amt ? ` of ${amt}` : ""} on lot${lot} was accepted.`],
    OUTBID: ["הצעתך נעקפה", `הצעה גבוהה יותר התקבלה לפריט${lot}${amt ? `. המחיר הנוכחי: ${amt}` : ""}.`, "You have been outbid", `A higher bid was accepted on lot${lot}${amt ? `. Current price: ${amt}` : ""}.`],
    LEADING_AGAIN: ["חזרת להוביל", `את/ה שוב מוביל/ה בפריט${lot}.`, "You are leading again", `You are leading again on lot${lot}.`],
    LOT_WON: ["זכית בפריט", `זכית בפריט${lot}${amt ? ` במחיר פטיש של ${amt}` : ""}. בית המכירות ייצור קשר לגבי התשלום והאיסוף.`, "You won a lot", `You won lot${lot}${amt ? ` at a hammer price of ${amt}` : ""}. The auction house will contact you about payment and collection.`],
    FAVORITE_LOT_SOON: ["פריט מהמועדפים עומד לעלות", `פריט${lot} מהמועדפים שלך עומד לעלות במכירה "${d.auctionTitle ?? ""}".`, "A favourite lot is coming up", `Lot${lot} from your favourites is coming up in "${d.auctionTitle ?? ""}".`],
    AUCTION_STARTING_SOON: ["המכירה מתחילה בקרוב", `המכירה "${d.auctionTitle ?? ""}" מתחילה בקרוב.`, "The auction starts soon", `"${d.auctionTitle ?? ""}" starts soon.`],
    AUCTION_STARTED: ["המכירה התחילה", `המכירה "${d.auctionTitle ?? ""}" התחילה.`, "The auction has started", `"${d.auctionTitle ?? ""}" has started.`],
    AUCTION_POSTPONED: ["המכירה נדחתה", `מועד המכירה "${d.auctionTitle ?? ""}" שונה.`, "The auction was rescheduled", `"${d.auctionTitle ?? ""}" was rescheduled.`],
    AUCTION_CANCELLED: ["המכירה בוטלה", `המכירה "${d.auctionTitle ?? ""}" בוטלה.`, "The auction was cancelled", `"${d.auctionTitle ?? ""}" was cancelled.`],
    FOLLOWED_HOUSE_NEW_AUCTION: ["מכירה חדשה בבית מכירות שבמעקב", `${d.houseName ?? ""} פרסם/ה מכירה חדשה: "${d.auctionTitle ?? ""}".`, "New auction from a house you follow", `${d.houseName ?? ""} published a new auction: "${d.auctionTitle ?? ""}".`],
    SAVED_SEARCH_MATCH: ["פריטים חדשים לחיפוש השמור", `נמצאו ${d.matchCount ?? 0} פריטים חדשים לחיפוש "${d.searchName ?? ""}".`, "New matches for your saved search", `${d.matchCount ?? 0} new lots match "${d.searchName ?? ""}".`],
    REGISTRATION_APPROVED: ["בקשת ההשתתפות אושרה", `בקשתך להשתתף במכירה "${d.auctionTitle ?? ""}" אושרה.`, "Registration approved", `Your registration for "${d.auctionTitle ?? ""}" was approved.`],
    REGISTRATION_DECLINED: ["בקשת ההשתתפות נדחתה", `בקשתך להשתתף במכירה "${d.auctionTitle ?? ""}" נדחתה.`, "Registration declined", `Your registration for "${d.auctionTitle ?? ""}" was declined.`],
    REGISTRATION_UPDATED: ["עדכון בבקשת ההשתתפות", `בקשתך להשתתף במכירה "${d.auctionTitle ?? ""}" עודכנה.`, "Registration updated", `Your registration for "${d.auctionTitle ?? ""}" was updated.`],
    INQUIRY_ANSWERED: ["התקבלה תשובה לשאלתך", `${d.houseName ?? "בית המכירות"} השיב/ה לשאלתך על פריט${lot}.`, "Your question was answered", `${d.houseName ?? "The auction house"} answered your question about lot${lot}.`],
  };
  const [subjHe, bodyHe, subjEn, bodyEn] = lines[type];
  const extra = d.message ? `\n\n${d.message}` : "";
  return {
    subject: `${subjHe} · ${subjEn} — FIND`,
    text: `${bodyHe}${extra}\n${url}\n\n—\n\n${bodyEn}${extra}\n${url}\n\nלשינוי העדפות ההתראות · Notification settings: ${url.replace(/\/he\/.*/, "/he/account/settings#notifications")}`,
  };
}
