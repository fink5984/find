/**
 * Platform overview (Phase 04.5): every number is a real aggregate query. Operational FIND data
 * excludes imported historical records and simulator sandboxes; historical results are reported
 * separately and are never added to FIND sales. Money is grouped by currency, never summed across
 * currencies. No revenue is shown: settlement does not exist yet.
 */
import { LiveStats } from "../live/application/live-stats.js";
import { Injectable } from "@nestjs/common";
import type { AdminOverviewDto, AdminTaskCode, AuditEventDto } from "@find/contracts";
import { PrismaService } from "../../database/prisma.service.js";
import { EngineMetrics } from "../auction-engine/application/metrics.js";
import { OutboxDispatcher } from "../auction-engine/events/outbox.dispatcher.js";
import { RealtimeHub } from "../auction-engine/events/realtime.hub.js";
import { AuditService } from "../audit/audit.service.js";

export const ADMIN_ACTION_PREFIXES = ["admin.", "settings.", "pricing.", "content.", "categories.", "users.", "system.", "platform."] as const;

@Injectable()
export class OverviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxDispatcher,
    private readonly hub: RealtimeHub,
    private readonly metrics: EngineMetrics,
    private readonly audit: AuditService,
    private readonly live: LiveStats,
  ) {}

  async overview(): Promise<AdminOverviewDto> {
    const db = this.prisma.client;
    const now = new Date();
    const live = await this.live.sessions(true);
    const op = { isExternalHistorical: false, isSandbox: false } as const;
    const [
      housesTotal,
      housesActive,
      housesSuspended,
      housesPublished,
      housesWithoutOwner,
      historicalProfiles,
      usersRegistered,
      usersVerified,
      usersSuspended,
      usersDeactivated,
      superAdmins,
      upcoming,
      active,
      completed,
      cancelled,
      drafts,
      historicalAuctions,
      publishedLots,
      historicalLots,
      pendingOwnerInvitations,
      failedImports,
      staleRegistrations,
    ] = await Promise.all([
      db.auctionHouse.count({ where: { isExternalHistorical: false } }),
      db.auctionHouse.count({ where: { isExternalHistorical: false, status: "ACTIVE" } }),
      db.auctionHouse.count({ where: { isExternalHistorical: false, status: "SUSPENDED" } }),
      db.auctionHouse.count({ where: { isExternalHistorical: false, publicationStatus: "PUBLISHED" } }),
      db.auctionHouse.count({ where: { isExternalHistorical: false, memberships: { none: { role: "OWNER", status: "ACTIVE" } } } }),
      db.auctionHouse.count({ where: { isExternalHistorical: true } }),
      db.user.count(),
      db.user.count({ where: { emailVerified: true } }),
      db.user.count({ where: { status: "SUSPENDED" } }),
      db.user.count({ where: { status: "DEACTIVATED" } }),
      db.user.count({ where: { platformRole: "SUPER_ADMIN", status: "ACTIVE" } }),
      db.auction.count({ where: { ...op, publicationStatus: { in: ["SCHEDULED", "PUBLISHED"] }, runState: { in: ["UPCOMING", "PRE_BIDDING"] } } }),
      db.auction.count({ where: { ...op, runState: { in: ["OPEN", "PAUSED"] } } }),
      db.auction.count({ where: { ...op, runState: "CLOSED" } }),
      db.auction.count({ where: { ...op, OR: [{ runState: "CANCELLED" }, { publicationStatus: "CANCELLED" }] } }),
      db.auction.count({ where: { ...op, publicationStatus: "DRAFT" } }),
      db.auction.count({ where: { isExternalHistorical: true } }),
      db.lot.count({ where: { isExternalHistorical: false, publicationStatus: "PUBLISHED", auction: { isSandbox: false } } }),
      db.lot.count({ where: { isExternalHistorical: true } }),
      db.houseInvitation.count({ where: { role: "OWNER", status: "PENDING", expiresAt: { gt: now } } }),
      db.historicalImportJob.count({ where: { status: { in: ["FAILED", "BLOCKED"] }, startedAt: { gt: new Date(now.getTime() - 30 * 86_400_000) } } }),
      db.bidderRegistration.count({ where: { status: "PENDING", createdAt: { lt: new Date(now.getTime() - 48 * 3_600_000) } } }),
    ]);

    // FIND operational awards (engine), excluding voided awards and simulator sandboxes, by currency.
    const sales = await db.auctionAward.groupBy({
      by: ["currency"],
      where: { status: { not: "VOIDED" }, auction: { isSandbox: false, isExternalHistorical: false } },
      _count: { _all: true },
      _sum: { hammerMinor: true },
      orderBy: { currency: "asc" },
    });
    // Imported historical results as published by the source (never FIND revenue), by currency.
    const historical = await db.$queryRaw<{ currency: string; n: bigint; total: bigint | null }[]>`
      SELECT a.currency, count(*) AS n, sum(l.sold_price_minor) AS total
        FROM lot l JOIN auction a ON a.id = l.auction_id
       WHERE l.is_external_historical AND l.result_status = 'SOLD' AND l.sold_price_minor IS NOT NULL
       GROUP BY a.currency ORDER BY a.currency`;

    const outbox = await this.outbox.health();
    const failures = Object.values(this.metrics.snapshot().failures).reduce((x, y) => x + (y as number), 0);
    const tasks: { code: AdminTaskCode; count: number }[] = [
      { code: "HOUSES_WITHOUT_OWNER", count: housesWithoutOwner },
      { code: "PENDING_OWNER_INVITATIONS", count: pendingOwnerInvitations },
      { code: "OUTBOX_FAILED", count: outbox.failed },
      { code: "HISTORICAL_IMPORT_FAILED", count: failedImports },
      { code: "PENDING_REGISTRATIONS_OVER_48H", count: staleRegistrations },
      { code: "SUSPENDED_HOUSES", count: housesSuspended },
    ];

    return {
      generatedAt: now.toISOString(),
      houses: { total: housesTotal, active: housesActive, suspended: housesSuspended, published: housesPublished, withoutOwner: housesWithoutOwner, historicalProfiles },
      users: { registered: usersRegistered, verified: usersVerified, suspended: usersSuspended, deactivated: usersDeactivated, superAdmins },
      auctions: { upcoming, active, completed, cancelled, drafts, historicalImported: historicalAuctions },
      lots: { publishedOperational: publishedLots, historicalImported: historicalLots },
      operationalSales: sales.map((s) => ({ currency: s.currency, awards: s._count._all, hammerTotal: { amountMinor: (s._sum.hammerMinor ?? 0n).toString(), currency: s.currency } })),
      historicalSales: historical.map((h) => ({ currency: h.currency, soldLots: Number(h.n), soldTotal: { amountMinor: (h.total ?? 0n).toString(), currency: h.currency } })),
      pendingTasks: tasks.filter((t) => t.count > 0),
      engine: { outboxPending: outbox.pending, outboxFailed: outbox.failed, oldestPendingAgeMs: outbox.oldestPendingAgeMs, realtimeListenerConnected: this.hub.connected, unexpectedFailures: failures },
      liveSessions: { available: true, preparing: live.PREPARING, ready: live.READY, live: live.LIVE, paused: live.PAUSED, completed: live.COMPLETED, broadcastsLive: (await this.live.broadcasts()).live, mediaProvider: this.live.media.name },
      recentActivity: await this.recentAdminActivity(10),
    };
  }

  async recentAdminActivity(take: number): Promise<AuditEventDto[]> {
    const page = await this.audit.list({ actionPrefixes: [...ADMIN_ACTION_PREFIXES] }, 1, take);
    return page.items;
  }
}
