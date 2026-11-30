import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { SLUG_PATTERN, type HistoricalResultRowDto, type HouseReportDto, type HouseResultRowDto, type LiveAuctionRowDto, type PageDto } from "@find/contracts";
import { IsOptional, IsString, Matches } from "class-validator";
import { PageQueryDto } from "../../common/pagination.js";
import { CurrentHouse, type HouseContext, HouseAccessGuard, RequirePermission } from "../identity/guards.js";
import { ManageAuctionsService } from "./auctions.manage.service.js";
import { ReportsService } from "./reports.service.js";

class ResultsQuery extends PageQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(SLUG_PATTERN) auction?: string;
}

@ApiTags("workspace")
@Controller("manage/houses/:houseSlug")
@UseGuards(HouseAccessGuard)
export class ManageReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly auctions: ManageAuctionsService,
  ) {}

  @Get("reports")
  @RequirePermission("house.view")
  @ApiOperation({ summary: "House report: counts, sold/unsold, hammer totals by currency, registrations; historical results separate" })
  report(@CurrentHouse() house: HouseContext): Promise<HouseReportDto> {
    return this.reports.houseReport(house.id);
  }

  @Get("results")
  @RequirePermission("catalog.view")
  @ApiOperation({ summary: "Operational awards of the house (engine results). Not settlement." })
  results(@CurrentHouse() house: HouseContext, @Query() q: ResultsQuery): Promise<PageDto<HouseResultRowDto>> {
    return this.reports.results(house.id, { auctionSlug: q.auction, page: q.page, pageSize: q.pageSize });
  }

  @Get("results/historical")
  @RequirePermission("catalog.view")
  @ApiOperation({ summary: "Imported historical results (as published by the source), separate from FIND results" })
  historical(@CurrentHouse() house: HouseContext, @Query() q: PageQueryDto): Promise<PageDto<HistoricalResultRowDto>> {
    return this.reports.historicalResults(house.id, { page: q.page, pageSize: q.pageSize });
  }

  @Get("live")
  @RequirePermission("catalog.view")
  @ApiOperation({ summary: "Auctions of the house whose engine is running (pre-bidding, open, paused)" })
  live(@CurrentHouse() house: HouseContext): Promise<LiveAuctionRowDto[]> {
    return this.reports.live(house.id);
  }

  @Get("auction-defaults")
  @RequirePermission("auction.edit")
  @ApiOperation({ summary: "Values a new auction receives from the house defaults (used to pre-fill the form)" })
  defaults(@CurrentHouse() house: HouseContext) {
    return this.auctions.newAuctionDefaults(house);
  }
}
