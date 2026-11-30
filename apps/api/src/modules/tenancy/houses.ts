import { Controller, Get, Injectable, Module, Param, Query } from "@nestjs/common";
import { ApiBadRequestResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiParam, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { HOUSE_SORTS, type HouseDetailDto, type HouseSort, type HouseSummaryDto, type PageDto } from "@find/contracts";
import { IsIn, IsOptional } from "class-validator";
import { notFound } from "../../common/errors.js";
import { PageQueryDto, skipTake, toPage } from "../../common/pagination.js";
import { HouseSlugPipe } from "../../common/params.js";
import { PrismaService } from "../../database/prisma.service.js";
import { ApiErrorSchema, HouseDetailSchema, HousePageSchema } from "../../openapi/schemas.js";
import { CatalogMapper } from "../catalog/catalog.mapper.js";
import { CatalogModule } from "../catalog/catalog.module.js";
import { publicAuctionWhere, publicHouseWhere } from "../catalog/visibility.js";
import { HouseProfileService } from "./house-profile.service.js";
import { TeamService } from "./team.service.js";

/**
 * Tenancy domain (package 01 scope): the public directory of auction houses.
 * Membership, staff roles and house administration arrive with the identity package.
 */

export class HouseListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: HOUSE_SORTS, default: HOUSE_SORTS[0] })
  @IsOptional()
  @IsIn(HOUSE_SORTS)
  sort: HouseSort = HOUSE_SORTS[0];
}

const houseSelect = {
  slug: true,
  name: true,
  city: true,
  countryCode: true,
  logoAsset: { select: { displayKey: true, thumbKey: true, width: true, height: true, status: true } },
  _count: { select: { auctions: { where: { publicationStatus: publicAuctionWhere.publicationStatus } } } },
} as const;

@Injectable()
export class HousesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mapper: CatalogMapper,
  ) {}

  async list(query: HouseListQueryDto): Promise<PageDto<HouseSummaryDto>> {
    const [total, rows] = await this.prisma.client.$transaction([
      this.prisma.client.auctionHouse.count({ where: publicHouseWhere }),
      this.prisma.client.auctionHouse.findMany({
        where: publicHouseWhere,
        orderBy: [{ name: "asc" }, { id: "asc" }],
        ...skipTake(query.page, query.pageSize),
        select: houseSelect,
      }),
    ]);
    return toPage(
      rows.map((r) => ({ slug: r.slug, name: r.name, logo: this.mapper.assetImage(r.logoAsset, r.name), city: r.city, countryCode: r.countryCode, auctionCount: r._count.auctions })),
      total,
      query.page,
      query.pageSize,
    );
  }

  async detail(slug: string): Promise<HouseDetailDto> {
    const row = await this.prisma.client.auctionHouse.findFirst({
      where: { ...publicHouseWhere, slug },
      select: { ...houseSelect, description: true, websiteUrl: true, timezone: true },
    });
    if (!row) throw notFound("House");
    return {
      slug: row.slug,
      name: row.name,
      logo: this.mapper.assetImage(row.logoAsset, row.name),
      city: row.city,
      countryCode: row.countryCode,
      auctionCount: row._count.auctions,
      description: row.description,
      websiteUrl: row.websiteUrl,
      timezone: row.timezone,
    };
  }
}

@ApiTags("houses")
@Controller("houses")
export class HousesController {
  constructor(private readonly houses: HousesService) {}

  @Get()
  @ApiOperation({ summary: "List public auction houses" })
  @ApiOkResponse({ type: HousePageSchema })
  @ApiBadRequestResponse({ type: ApiErrorSchema })
  list(@Query() query: HouseListQueryDto): Promise<PageDto<HouseSummaryDto>> {
    return this.houses.list(query);
  }

  @Get(":houseSlug")
  @ApiOperation({ summary: "Public auction house profile" })
  @ApiParam({ name: "houseSlug", example: "beit-arava" })
  @ApiOkResponse({ type: HouseDetailSchema })
  @ApiNotFoundResponse({ type: ApiErrorSchema })
  detail(@Param("houseSlug", HouseSlugPipe) slug: string): Promise<HouseDetailDto> {
    return this.houses.detail(slug);
  }
}

@Module({
  imports: [CatalogModule],
  controllers: [HousesController],
  providers: [HousesService, TeamService, HouseProfileService],
  exports: [TeamService, HouseProfileService],
})
export class TenancyModule {}
