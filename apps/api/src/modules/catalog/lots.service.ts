import { Injectable } from "@nestjs/common";
import { parseDecimalToMinor, type LotDetailDto, type LotResultFilter, type LotSort, type LotSummaryDto, type PageDto } from "@find/contracts";
import { type Prisma } from "@find/db";
import { notFound } from "../../common/errors.js";
import { skipTake, toPage } from "../../common/pagination.js";
import { PrismaService } from "../../database/prisma.service.js";
import { CURRENCY_EXPONENT } from "../auction-engine/domain/money.js";
import { auctionPhase, CatalogMapper, lotDetailSelect, lotSummarySelect } from "./catalog.mapper.js";
import { AuctionsService } from "./auctions.service.js";
import { type AuctionLotsQueryDto, type LotSearchQueryDto } from "./dto/catalog-query.dto.js";
import { auctionWhenFilter, escapeLike, publicLotWhere } from "./visibility.js";

/**
 * Deterministic orderings (always end with a unique tie-breaker so pagination is stable).
 * Price sorts group by currency first: amounts in different currencies are not comparable.
 */
const SEARCH_ORDER: Record<LotSort, Prisma.LotOrderByWithRelationInput[]> = {
  catalog: [{ auction: { startsAt: "asc" } }, { auctionId: "asc" }, { sortOrder: "asc" }],
  price_asc: [{ auction: { currency: "asc" } }, { startingPriceMinor: "asc" }, { id: "asc" }],
  price_desc: [{ auction: { currency: "asc" } }, { startingPriceMinor: "desc" }, { id: "asc" }],
  newest: [{ createdAt: "desc" }, { id: "asc" }],
  sold_desc: [{ auction: { currency: "asc" } }, { soldPriceMinor: { sort: "desc", nulls: "last" } }, { id: "asc" }],
  sold_asc: [{ auction: { currency: "asc" } }, { soldPriceMinor: { sort: "asc", nulls: "last" } }, { id: "asc" }],
};

const AUCTION_ORDER: Record<LotSort, Prisma.LotOrderByWithRelationInput[]> = {
  catalog: [{ sortOrder: "asc" }],
  price_asc: [{ startingPriceMinor: "asc" }, { sortOrder: "asc" }],
  price_desc: [{ startingPriceMinor: "desc" }, { sortOrder: "asc" }],
  newest: [{ createdAt: "desc" }, { sortOrder: "asc" }],
  sold_desc: [{ soldPriceMinor: { sort: "desc", nulls: "last" } }, { sortOrder: "asc" }],
  sold_asc: [{ soldPriceMinor: { sort: "asc", nulls: "last" } }, { sortOrder: "asc" }],
};

/**
 * Result filter (Phase 04.6). Imported lots carry the source result (`resultStatus`); FIND lots
 * carry the engine outcome in `status`.
 */
export function resultWhere(result: LotResultFilter): Prisma.LotWhereInput {
  const map = {
    sold: { source: ["SOLD"], status: ["SOLD"] },
    unsold: { source: ["UNSOLD"], status: ["UNSOLD"] },
    withdrawn: { source: ["WITHDRAWN", "CANCELLED"], status: ["WITHDRAWN", "CANCELLED"] },
  } as const;
  const m = map[result];
  return { OR: [{ resultStatus: { in: [...m.source] } }, { AND: [{ resultStatus: null }, { status: { in: [...m.status] } }] }] };
}

@Injectable()
export class LotsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mapper: CatalogMapper,
    private readonly auctions: AuctionsService,
  ) {}

  async search(query: LotSearchQueryDto): Promise<PageDto<LotSummaryDto>> {
    const filters: Prisma.LotWhereInput[] = [publicLotWhere];
    if (query.when !== "all") filters.push({ auction: auctionWhenFilter(query.when) });
    if (query.category) filters.push({ category: { slug: query.category } });
    if (query.house) filters.push({ house: { slug: query.house } });
    if (query.q) {
      const pattern = escapeLike(query.q);
      filters.push({
        OR: [
          { title: { contains: pattern, mode: "insensitive" } },
          { description: { contains: pattern, mode: "insensitive" } },
          { lotNumber: query.q.toUpperCase() },
        ],
      });
    }
    return this.page({ AND: filters }, SEARCH_ORDER[query.sort], query.page, query.pageSize);
  }

  async listForAuction(houseSlug: string, auctionSlug: string, query: AuctionLotsQueryDto): Promise<PageDto<LotSummaryDto>> {
    const auctionId = await this.auctions.findPublicAuctionId(houseSlug, auctionSlug);
    if (!auctionId) throw notFound("Auction");
    const auction = await this.prisma.client.auction.findUniqueOrThrow({ where: { id: auctionId }, select: { currency: true, runState: true, isExternalHistorical: true } });
    const filters: Prisma.LotWhereInput[] = [publicLotWhere, { auctionId }];
    if (query.category) filters.push({ category: { slug: query.category } });
    if (query.result) filters.push(resultWhere(query.result));
    if (query.q) {
      const pattern = escapeLike(query.q);
      filters.push({ OR: [{ title: { contains: pattern, mode: "insensitive" } }, { description: { contains: pattern, mode: "insensitive" } }, { lotNumber: query.q.toUpperCase() }] });
    }
    // Price range in the auction currency: the final price once the sale is over, else the opening price.
    const finished = ["ENDED", "HISTORICAL"].includes(auctionPhase(auction));
    const exp = CURRENCY_EXPONENT[auction.currency] ?? 2;
    const min = query.minPrice ? parseDecimalToMinor(query.minPrice, exp) : null;
    const max = query.maxPrice ? parseDecimalToMinor(query.maxPrice, exp) : null;
    if (min !== null || max !== null) {
      const range = { ...(min !== null ? { gte: BigInt(min) } : {}), ...(max !== null ? { lte: BigInt(max) } : {}) };
      filters.push(finished ? { soldPriceMinor: range } : { startingPriceMinor: range });
    }
    return this.page({ AND: filters }, AUCTION_ORDER[query.sort], query.page, query.pageSize);
  }

  async detail(houseSlug: string, auctionSlug: string, lotNumber: string): Promise<LotDetailDto> {
    // The house/auction/lot triple must match exactly; a lot reached through another house's
    // or another auction's URL is a 404.
    const row = await this.prisma.client.lot.findFirst({
      where: { AND: [publicLotWhere, { lotNumber, auction: { slug: auctionSlug, house: { slug: houseSlug } } }] },
      select: lotDetailSelect,
    });
    if (!row) throw notFound("Lot");

    const neighbour = { AND: [publicLotWhere, { auctionId: row.auctionId }] } satisfies Prisma.LotWhereInput;
    const [previous, next] = await Promise.all([
      this.prisma.client.lot.findFirst({
        where: { AND: [neighbour, { sortOrder: { lt: row.sortOrder } }] },
        orderBy: { sortOrder: "desc" },
        select: { lotNumber: true },
      }),
      this.prisma.client.lot.findFirst({
        where: { AND: [neighbour, { sortOrder: { gt: row.sortOrder } }] },
        orderBy: { sortOrder: "asc" },
        select: { lotNumber: true },
      }),
    ]);
    return this.mapper.lotDetail(row, previous?.lotNumber ?? null, next?.lotNumber ?? null);
  }

  private async page(
    where: Prisma.LotWhereInput,
    orderBy: Prisma.LotOrderByWithRelationInput[],
    page: number,
    pageSize: number,
  ): Promise<PageDto<LotSummaryDto>> {
    const [total, rows] = await this.prisma.client.$transaction([
      this.prisma.client.lot.count({ where }),
      this.prisma.client.lot.findMany({ where, orderBy, ...skipTake(page, pageSize), select: lotSummarySelect }),
    ]);
    return toPage(
      rows.map((r) => this.mapper.lotSummary(r)),
      total,
      page,
      pageSize,
    );
  }
}
