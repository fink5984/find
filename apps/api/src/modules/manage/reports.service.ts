/**
 * Reporting read models (Phase 04.5) for the house workspace and platform administration.
 * Rules: real aggregates only; money grouped by currency (never added across currencies);
 * operational FIND results (engine awards) and imported historical results are always separate;
 * simulator sandboxes are excluded; no settlement or payment data exists or is implied.
 */
import { Injectable } from "@nestjs/common";
import {
  AUCTION_PUBLICATION_STATUSES,
  AUCTION_RUN_STATES,
  type AdminAuctionRowDto,
  type AuctionPublicationStatus,
  type AuctionRunState,
  type HistoricalResultRowDto,
  type HouseReportDto,
  type HouseResultRowDto,
  type LiveAuctionRowDto,
  type PageDto,
} from "@find/contracts";
import { type Prisma } from "@find/db";
import { skipTake, toPage } from "../../common/pagination.js";
import { PrismaService } from "../../database/prisma.service.js";

const LIVE_STATES: AuctionRunState[] = ["PRE_BIDDING", "OPEN", "PAUSED"];

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  async houseReport(houseId: string): Promise<HouseReportDto> {
    const db = this.prisma.client;
    const op = { houseId, isSandbox: false, isExternalHistorical: false } as const;
    const [byPub, byRun, historicalAuctions, lotsByStatus, lotsTotal, lotsPublished, awards, regs, approvedBidders] = await Promise.all([
      db.auction.groupBy({ by: ["publicationStatus"], where: op, _count: { _all: true } }),
      db.auction.groupBy({ by: ["runState"], where: op, _count: { _all: true } }),
      db.auction.count({ where: { houseId, isExternalHistorical: true } }),
      db.lot.groupBy({ by: ["status"], where: { houseId, isExternalHistorical: false, auction: { isSandbox: false } }, _count: { _all: true } }),
      db.lot.count({ where: { houseId, isExternalHistorical: false, auction: { isSandbox: false } } }),
      db.lot.count({ where: { houseId, isExternalHistorical: false, publicationStatus: "PUBLISHED", auction: { isSandbox: false } } }),
      db.auctionAward.groupBy({ by: ["currency"], where: { houseId, status: { not: "VOIDED" }, auction: { isSandbox: false } }, _count: { _all: true }, _sum: { hammerMinor: true }, orderBy: { currency: "asc" } }),
      db.bidderRegistration.groupBy({ by: ["status"], where: { houseId, auction: { isSandbox: false } }, _count: { _all: true } }),
      db.bidderRegistration.findMany({ where: { houseId, status: "APPROVED", auction: { isSandbox: false } }, distinct: ["userId"], select: { userId: true } }),
    ]);
    const historical = await db.$queryRaw<{ currency: string; n: bigint; total: bigint | null }[]>`
      SELECT a.currency, count(*) AS n, sum(l.sold_price_minor) AS total
        FROM lot l JOIN auction a ON a.id = l.auction_id
       WHERE l.house_id = ${houseId}::uuid AND l.is_external_historical AND l.result_status = 'SOLD' AND l.sold_price_minor IS NOT NULL
       GROUP BY a.currency ORDER BY a.currency`;
    const lot = (s: string) => lotsByStatus.find((g) => g.status === s)?._count._all ?? 0;
    const reg = (s: string) => regs.find((g) => g.status === s)?._count._all ?? 0;
    return {
      generatedAt: new Date().toISOString(),
      auctions: {
        total: byPub.reduce((x, g) => x + g._count._all, 0),
        byPublication: Object.fromEntries(AUCTION_PUBLICATION_STATUSES.map((s) => [s, byPub.find((g) => g.publicationStatus === s)?._count._all ?? 0])) as Record<AuctionPublicationStatus, number>,
        byRunState: Object.fromEntries(AUCTION_RUN_STATES.map((s) => [s, byRun.find((g) => g.runState === s)?._count._all ?? 0])) as Record<AuctionRunState, number>,
        historical: historicalAuctions,
      },
      lots: { total: lotsTotal, published: lotsPublished, sold: lot("SOLD"), unsold: lot("UNSOLD"), withdrawn: lot("WITHDRAWN"), open: lot("OPEN") + lot("PAUSED") + lot("CLOSING") },
      hammerTotals: awards.map((a) => ({ currency: a.currency, awards: a._count._all, total: { amountMinor: (a._sum.hammerMinor ?? 0n).toString(), currency: a.currency } })),
      registrations: { total: regs.reduce((x, g) => x + g._count._all, 0), approved: reg("APPROVED"), pending: reg("PENDING") + reg("INFO_REQUESTED"), declined: reg("DECLINED"), distinctApprovedBidders: approvedBidders.length },
      historical: {
        auctions: historicalAuctions,
        soldLots: historical.reduce((x, h) => x + Number(h.n), 0),
        totals: historical.map((h) => ({ currency: h.currency, soldLots: Number(h.n), total: { amountMinor: (h.total ?? 0n).toString(), currency: h.currency } })),
      },
    };
  }

  /** Operational awards of a house (engine results), newest first. */
  async results(houseId: string, q: { auctionSlug?: string; page: number; pageSize: number }): Promise<PageDto<HouseResultRowDto>> {
    const where: Prisma.AuctionAwardWhereInput = { houseId, auction: { isSandbox: false, ...(q.auctionSlug ? { slug: q.auctionSlug } : {}) } };
    const [total, rows] = await this.prisma.client.$transaction([
      this.prisma.client.auctionAward.count({ where }),
      this.prisma.client.auctionAward.findMany({
        where,
        orderBy: [{ closedAt: "desc" }, { id: "asc" }],
        ...skipTake(q.page, q.pageSize),
        select: { hammerMinor: true, currency: true, status: true, closedAt: true, winner: { select: { name: true } }, lot: { select: { lotNumber: true, title: true } }, auction: { select: { slug: true, title: true, currency: true } } },
      }),
    ]);
    return toPage(
      rows.map((r) => ({ auction: r.auction, lotNumber: r.lot.lotNumber, lotTitle: r.lot.title, hammer: { amountMinor: r.hammerMinor.toString(), currency: r.currency }, winner: r.winner ? { name: r.winner.name } : null, status: r.status, closedAt: r.closedAt.toISOString() })),
      total,
      q.page,
      q.pageSize,
    );
  }

  /** Imported historical results of a house (as published by the source), clearly separate. */
  async historicalResults(houseId: string, q: { page: number; pageSize: number }): Promise<PageDto<HistoricalResultRowDto>> {
    const where: Prisma.LotWhereInput = { houseId, isExternalHistorical: true, resultStatus: { not: null } };
    const [total, rows] = await this.prisma.client.$transaction([
      this.prisma.client.lot.count({ where }),
      this.prisma.client.lot.findMany({ where, orderBy: [{ soldAt: "desc" }, { id: "asc" }], ...skipTake(q.page, q.pageSize), select: { lotNumber: true, title: true, soldPriceMinor: true, resultStatus: true, soldAt: true, auction: { select: { slug: true, title: true, currency: true } } } }),
    ]);
    return toPage(
      rows.map((r) => ({ auction: { slug: r.auction.slug, title: r.auction.title }, lotNumber: r.lotNumber, lotTitle: r.title, soldPrice: r.soldPriceMinor === null ? null : { amountMinor: r.soldPriceMinor.toString(), currency: r.auction.currency }, resultStatus: r.resultStatus, soldAt: r.soldAt?.toISOString() ?? null })),
      total,
      q.page,
      q.pageSize,
    );
  }

  /** Auctions whose engine is in a running state (pre-bidding, open, paused). */
  async live(houseId: string | null): Promise<LiveAuctionRowDto[]> {
    const rows = await this.prisma.client.auction.findMany({
      where: { ...(houseId ? { houseId } : {}), isSandbox: false, isExternalHistorical: false, runState: { in: LIVE_STATES } },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }],
      take: 200,
      select: { id: true, slug: true, title: true, format: true, runState: true, startsAt: true, timezone: true, house: { select: { slug: true, name: true } }, _count: { select: { lots: true } } },
    });
    const ids = rows.map((r) => r.id);
    const [byStatus, last] = await Promise.all([
      ids.length ? this.prisma.client.lot.groupBy({ by: ["auctionId", "status"], where: { auctionId: { in: ids } }, _count: { _all: true } }) : Promise.resolve([]),
      ids.length ? this.prisma.client.auctionEvent.groupBy({ by: ["auctionId"], where: { auctionId: { in: ids } }, _max: { occurredAt: true } }) : Promise.resolve([]),
    ]);
    const n = (id: string, statuses: string[]) => byStatus.filter((g) => g.auctionId === id && statuses.includes(g.status)).reduce((x, g) => x + g._count._all, 0);
    return rows.map((r) => ({
      slug: r.slug,
      title: r.title,
      house: r.house,
      format: r.format,
      runState: r.runState,
      startsAt: r.startsAt.toISOString(),
      timezone: r.timezone,
      openLots: n(r.id, ["OPEN", "PAUSED", "CLOSING"]),
      soldLots: n(r.id, ["SOLD"]),
      totalLots: r._count.lots,
      lastEventAt: last.find((l) => l.auctionId === r.id)?._max.occurredAt?.toISOString() ?? null,
    }));
  }

  /** Platform-wide auction directory (super admin). */
  async platformAuctions(q: { q?: string; status?: AuctionPublicationStatus; runState?: AuctionRunState; kind?: "OPERATIONAL" | "HISTORICAL"; house?: string; page: number; pageSize: number }): Promise<PageDto<AdminAuctionRowDto>> {
    const where: Prisma.AuctionWhereInput = {
      isSandbox: false,
      ...(q.q ? { OR: [{ title: { contains: q.q, mode: "insensitive" } }, { slug: { contains: q.q.toLowerCase() } }] } : {}),
      ...(q.status ? { publicationStatus: q.status } : {}),
      ...(q.runState ? { runState: q.runState } : {}),
      ...(q.kind ? { isExternalHistorical: q.kind === "HISTORICAL" } : {}),
      ...(q.house ? { house: { slug: q.house } } : {}),
    };
    const [total, rows] = await this.prisma.client.$transaction([
      this.prisma.client.auction.count({ where }),
      this.prisma.client.auction.findMany({
        where,
        orderBy: [{ startsAt: "desc" }, { id: "asc" }],
        ...skipTake(q.page, q.pageSize),
        select: { slug: true, title: true, format: true, publicationStatus: true, runState: true, startsAt: true, timezone: true, currency: true, isExternalHistorical: true, house: { select: { slug: true, name: true } }, execution: { select: { auctionId: true } }, _count: { select: { lots: true } } },
      }),
    ]);
    return toPage(
      rows.map((r) => ({ slug: r.slug, title: r.title, house: r.house, format: r.format, publicationStatus: r.publicationStatus, runState: r.runState, startsAt: r.startsAt.toISOString(), timezone: r.timezone, currency: r.currency, lotCount: r._count.lots, isHistorical: r.isExternalHistorical, engineInitialised: Boolean(r.execution) })),
      total,
      q.page,
      q.pageSize,
    );
  }
}
