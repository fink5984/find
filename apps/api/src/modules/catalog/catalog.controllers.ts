import { Controller, Get, Param, Query } from "@nestjs/common";
import { ApiBadRequestResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from "@nestjs/swagger";
import { type AuctionDetailDto, type AuctionSummaryDto, type CategoryDto, type LotDetailDto, type LotSummaryDto, type PageDto } from "@find/contracts";
import { AuctionSlugPipe, HouseSlugPipe, LotNumberPipe } from "../../common/params.js";
import { ApiErrorSchema, AuctionDetailSchema, AuctionPageSchema, CategorySchema, LotDetailSchema, LotPageSchema } from "../../openapi/schemas.js";
import { AuctionsService } from "./auctions.service.js";
import { CategoriesService } from "./categories.service.js";
import { AuctionListQueryDto, AuctionLotsQueryDto, LotSearchQueryDto } from "./dto/catalog-query.dto.js";
import { LotsService } from "./lots.service.js";

const HOUSE_PARAM = { name: "houseSlug", example: "beit-arava" } as const;
const AUCTION_PARAM = { name: "auctionSlug", example: "highlights-2026" } as const;

@ApiTags("auctions")
@Controller()
export class AuctionsController {
  constructor(
    private readonly auctions: AuctionsService,
    private readonly lots: LotsService,
  ) {}

  @Get("auctions")
  @ApiOperation({ summary: "List public auctions (default: upcoming, soonest first)" })
  @ApiOkResponse({ type: AuctionPageSchema })
  @ApiBadRequestResponse({ type: ApiErrorSchema })
  list(@Query() query: AuctionListQueryDto): Promise<PageDto<AuctionSummaryDto>> {
    return this.auctions.list(query);
  }

  @Get("houses/:houseSlug/auctions/:auctionSlug")
  @ApiOperation({ summary: "Public auction detail (auction slugs are unique per house)" })
  @ApiParam(HOUSE_PARAM)
  @ApiParam(AUCTION_PARAM)
  @ApiOkResponse({ type: AuctionDetailSchema })
  @ApiNotFoundResponse({ type: ApiErrorSchema })
  detail(
    @Param("houseSlug", HouseSlugPipe) houseSlug: string,
    @Param("auctionSlug", AuctionSlugPipe) auctionSlug: string,
  ): Promise<AuctionDetailDto> {
    return this.auctions.detail(houseSlug, auctionSlug);
  }

  @Get("houses/:houseSlug/auctions/:auctionSlug/lots")
  @ApiOperation({ summary: "Public lots of one auction, in catalogue order by default" })
  @ApiParam(HOUSE_PARAM)
  @ApiParam(AUCTION_PARAM)
  @ApiOkResponse({ type: LotPageSchema })
  @ApiBadRequestResponse({ type: ApiErrorSchema })
  @ApiNotFoundResponse({ type: ApiErrorSchema })
  auctionLots(
    @Param("houseSlug", HouseSlugPipe) houseSlug: string,
    @Param("auctionSlug", AuctionSlugPipe) auctionSlug: string,
    @Query() query: AuctionLotsQueryDto,
  ): Promise<PageDto<LotSummaryDto>> {
    return this.lots.listForAuction(houseSlug, auctionSlug, query);
  }
}

@ApiTags("lots")
@Controller()
export class LotsController {
  constructor(private readonly lots: LotsService) {}

  @Get("lots")
  @ApiOperation({ summary: "Search and filter public lots" })
  @ApiOkResponse({ type: LotPageSchema })
  @ApiBadRequestResponse({ type: ApiErrorSchema })
  search(@Query() query: LotSearchQueryDto): Promise<PageDto<LotSummaryDto>> {
    return this.lots.search(query);
  }

  @Get("houses/:houseSlug/auctions/:auctionSlug/lots/:lotNumber")
  @ApiOperation({ summary: "Public lot detail. House, auction and lot number must all match." })
  @ApiParam(HOUSE_PARAM)
  @ApiParam(AUCTION_PARAM)
  @ApiParam({ name: "lotNumber", example: "4A" })
  @ApiOkResponse({ type: LotDetailSchema })
  @ApiNotFoundResponse({ type: ApiErrorSchema })
  detail(
    @Param("houseSlug", HouseSlugPipe) houseSlug: string,
    @Param("auctionSlug", AuctionSlugPipe) auctionSlug: string,
    @Param("lotNumber", LotNumberPipe) lotNumber: string,
  ): Promise<LotDetailDto> {
    return this.lots.detail(houseSlug, auctionSlug, lotNumber);
  }
}

@ApiTags("categories")
@Controller()
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get("categories")
  @ApiOperation({ summary: "Platform category taxonomy with public lot counts" })
  @ApiOkResponse({ type: [CategorySchema] })
  list(): Promise<CategoryDto[]> {
    return this.categories.list();
  }
}
