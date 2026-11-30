import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import { hasPermission, type InquiryStatus, type LotRefInput, type ManageInquiryDto, type LotInquiryCreatedDto, type PageDto } from "@find/contracts";
import { ApiException, conflict, invalid, notFound } from "../../common/errors.js";
import { JsonLogger } from "../../common/logger.js";
import { skipTake, toPage } from "../../common/pagination.js";
import { APP_CONFIG, type AppConfig } from "../../config/app-config.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { MailService } from "../mail/mail.service.js";
import { AccountService } from "./account.service.js";
import { NotificationsService } from "./notifications.service.js";

/** Database-backed limits: valid across API instances and restarts. */
const LIMITS = { perTenMinutes: 3, perDay: 10 } as const;

/**
 * Buyer questions about a lot (Phase 04.6). Stored for the house (house workspace → Inquiries),
 * staff with review permission are emailed, and the buyer is notified when answered. Staff email
 * addresses are never shown to buyers; the buyer's address is shown to the house only.
 */
@Injectable()
export class InquiriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly account: AccountService,
    private readonly notifications: NotificationsService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    private readonly logger: JsonLogger,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async ask(userId: string, ref: LotRefInput, rawMessage: string, requestId: string | null): Promise<LotInquiryCreatedDto> {
    const message = rawMessage.replace(/\r\n/g, "\n").trim();
    if (message.length < 5) throw invalid("message", "TOO_SHORT");
    if (message.length > 2000) throw invalid("message", "TOO_LONG");
    const lot = await this.account.resolveLot(ref);
    if (!lot) throw notFound("Lot");
    const now = Date.now();
    const [recent, today, duplicate] = await Promise.all([
      this.prisma.client.lotInquiry.count({ where: { userId, createdAt: { gt: new Date(now - 10 * 60_000) } } }),
      this.prisma.client.lotInquiry.count({ where: { userId, createdAt: { gt: new Date(now - 24 * 3600_000) } } }),
      this.prisma.client.lotInquiry.findFirst({ where: { userId, lotId: lot.id, message, createdAt: { gt: new Date(now - 24 * 3600_000) } }, select: { id: true } }),
    ]);
    if (recent >= LIMITS.perTenMinutes || today >= LIMITS.perDay) throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, "RATE_LIMITED", "RATE_LIMITED");
    if (duplicate) throw conflict("DUPLICATE_INQUIRY");
    const row = await this.prisma.client.lotInquiry.create({ data: { houseId: lot.houseId, lotId: lot.id, userId, message }, select: { id: true, createdAt: true, lot: { select: { lotNumber: true, title: true, auction: { select: { slug: true, title: true } } } }, house: { select: { slug: true } } } });
    await this.audit.record({ actorUserId: userId, houseId: lot.houseId, action: "lot.inquiry_created", targetType: "lot", targetId: lot.id, requestId, metadata: { inquiryId: row.id } });
    // Staff who can answer are told by email (best effort; the inquiry is already stored).
    const staff = await this.prisma.client.houseMembership.findMany({ where: { houseId: lot.houseId, status: "ACTIVE" }, select: { role: true, user: { select: { email: true, status: true } } } });
    const url = `${this.config.publicWebUrl}/he/management/houses/${row.house.slug}/inquiries`;
    for (const m of staff) {
      if (m.user.status !== "ACTIVE" || !hasPermission(m.role, "bidders.review")) continue;
      await this.mail
        .send({
          to: m.user.email,
          template: "inquiry_received",
          subject: `שאלה חדשה על פריט ${row.lot.lotNumber} · New question about lot ${row.lot.lotNumber}`,
          text: `התקבלה שאלה חדשה על פריט ${row.lot.lotNumber} ("${row.lot.title}") במכירה "${row.lot.auction.title}".\n${url}\n\n—\n\nA buyer asked a question about lot ${row.lot.lotNumber} ("${row.lot.title}") in "${row.lot.auction.title}".\n${url}`,
        })
        .catch((e: unknown) => this.logger.event("warn", "inquiry_mail_failed", { error: e instanceof Error ? e.name : "unknown" }));
    }
    return { id: row.id, createdAt: row.createdAt.toISOString() };
  }

  async list(houseId: string, q: { page: number; pageSize: number; status?: InquiryStatus }): Promise<PageDto<ManageInquiryDto>> {
    const where = { houseId, ...(q.status ? { status: q.status } : {}) };
    const [total, rows] = await this.prisma.client.$transaction([
      this.prisma.client.lotInquiry.count({ where }),
      this.prisma.client.lotInquiry.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        ...skipTake(q.page, q.pageSize),
        select: { id: true, status: true, message: true, reply: true, createdAt: true, answeredAt: true, asker: { select: { name: true, email: true } }, lot: { select: { lotNumber: true, title: true, auction: { select: { slug: true, title: true } } } } },
      }),
    ]);
    return toPage(
      rows.map((r) => ({
        id: r.id,
        status: r.status as InquiryStatus,
        message: r.message,
        reply: r.reply,
        createdAt: r.createdAt.toISOString(),
        answeredAt: r.answeredAt?.toISOString() ?? null,
        asker: r.asker,
        lot: { lotNumber: r.lot.lotNumber, title: r.lot.title, auctionSlug: r.lot.auction.slug, auctionTitle: r.lot.auction.title },
      })),
      total,
      q.page,
      q.pageSize,
    );
  }

  /** Answer (notifies the buyer) or close an inquiry of this house only. */
  async respond(houseId: string, actorUserId: string, id: string, input: { reply?: string; status: "ANSWERED" | "CLOSED" }, requestId: string | null): Promise<void> {
    const inq = await this.prisma.client.lotInquiry.findFirst({ where: { id, houseId }, select: { id: true, userId: true, lotId: true, lot: { select: { lotNumber: true, title: true, auctionId: true, auction: { select: { title: true } } } }, house: { select: { name: true } } } });
    if (!inq) throw notFound("Inquiry");
    const reply = input.reply?.trim() ?? "";
    if (input.status === "ANSWERED" && reply.length < 1) throw invalid("reply", "REQUIRED");
    if (reply.length > 4000) throw invalid("reply", "TOO_LONG");
    await this.prisma.client.$transaction(async (tx) => {
      await tx.lotInquiry.update({ where: { id }, data: { status: input.status, ...(input.status === "ANSWERED" ? { reply, answeredById: actorUserId, answeredAt: new Date() } : {}) } });
      if (input.status === "ANSWERED") {
        await this.notifications.notify(
          [{ userId: inq.userId, type: "INQUIRY_ANSWERED", dedupeKey: `inquiry:${id}:answered`, houseId, auctionId: inq.lot.auctionId, lotId: inq.lotId, data: { houseName: inq.house.name, auctionTitle: inq.lot.auction.title, lotTitle: inq.lot.title, lotNumber: inq.lot.lotNumber, message: reply.slice(0, 1000) } }],
          tx,
        );
      }
      await this.audit.record({ actorUserId, houseId, action: `lot.inquiry_${input.status.toLowerCase()}`, targetType: "lot", targetId: inq.lotId, requestId, metadata: { inquiryId: id } }, tx);
    });
  }
}
