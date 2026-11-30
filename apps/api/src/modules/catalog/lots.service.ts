import { Injectable } from "@nestjs/common";
import { type LotDetailDto, type LotSort, type LotSummaryDto, type PageDto } from "@find/contracts";
import { type Prisma } from "@find/db";
import { notFound } from "../../common/errors.js";
import { skipTake, toPage } from "../../common/pagination.js";
import { PrismaService } from "../../database/prisma.service.js";
import { CatalogMapper, lotDetailSelect, lotSummarySelect } from "./catalog.mapper.js";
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
};

const AUCTION_ORDER: Record<LotSort, Prisma.LotOrderByWithRelationInput[]> = {
  catalog: [{ sortOrder: "asc" }],
  price_asc: [{ startingPriceMinor: "asc" }, { sortOrder: "asc" }],
  price_desc: [{ startingPriceMinor: "desc" }, { sortOrder: "asc" }],
  newest: [{ createdAt: "desc" }, { sortOrder: "asc" }],
};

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
    return this.page({ AND: [publicLotWhere, { auctionId }] }, AUCTION_ORDER[query.sort], query.page, query.pageSize);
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
