import { Injectable } from "@nestjs/common";
import { type AuctionDetailDto, type AuctionSort, type AuctionSummaryDto, type PageDto } from "@find/contracts";
import { type Prisma } from "@find/db";
import { notFound } from "../../common/errors.js";
import { skipTake, toPage } from "../../common/pagination.js";
import { PrismaService } from "../../database/prisma.service.js";
import { auctionDetailSelect, auctionSummarySelect, CatalogMapper } from "./catalog.mapper.js";
import { type AuctionListQueryDto } from "./dto/catalog-query.dto.js";
import { auctionWhenFilter, publicAuctionWhere } from "./visibility.js";

const ORDER: Record<AuctionSort, Prisma.AuctionOrderByWithRelationInput[]> = {
  starts_soon: [{ startsAt: "asc" }, { id: "asc" }],
  starts_latest: [{ startsAt: "desc" }, { id: "asc" }],
  title: [{ title: "asc" }, { id: "asc" }],
};

@Injectable()
export class AuctionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mapper: CatalogMapper,
  ) {}

  async list(query: AuctionListQueryDto): Promise<PageDto<AuctionSummaryDto>> {
    const filters: Prisma.AuctionWhereInput[] = [publicAuctionWhere, auctionWhenFilter(query.when)];
    if (query.house) filters.push({ house: { slug: query.house } });
    const where: Prisma.AuctionWhereInput = { AND: filters };

    const [total, rows] = await this.prisma.client.$transaction([
      this.prisma.client.auction.count({ where }),
      this.prisma.client.auction.findMany({
        where,
        orderBy: ORDER[query.sort],
        ...skipTake(query.page, query.pageSize),
        select: auctionSummarySelect,
      }),
    ]);
    return toPage(
      rows.map((r) => this.mapper.auctionSummary(r)),
      total,
      query.page,
      query.pageSize,
    );
  }

  async detail(houseSlug: string, auctionSlug: string): Promise<AuctionDetailDto> {
    const row = await this.prisma.client.auction.findFirst({
      where: { AND: [publicAuctionWhere, { slug: auctionSlug, house: { slug: houseSlug } }] },
      select: auctionDetailSelect,
    });
    if (!row) throw notFound("Auction");
    return this.mapper.auctionDetail(row);
  }

  /** Internal id of a public auction addressed by (house slug, auction slug), or null. */
  async findPublicAuctionId(houseSlug: string, auctionSlug: string): Promise<string | null> {
    const row = await this.prisma.client.auction.findFirst({
      where: { AND: [publicAuctionWhere, { slug: auctionSlug, house: { slug: houseSlug } }] },
      select: { id: true },
    });
    return row?.id ?? null;
  }
}
