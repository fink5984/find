import { Module } from "@nestjs/common";
import { CatalogModule } from "../catalog/catalog.module.js";
import { ImportService } from "../imports/import.service.js";
import { ParticipationModule } from "../participation/participation.module.js";
import { TenancyModule } from "../tenancy/houses.js";
import { ManageAuctionsService } from "./auctions.manage.service.js";
import { DashboardService } from "./dashboard.service.js";
import { ManageLotsService } from "./lots.manage.service.js";
import { ManageAuctionsController, ManageBiddersTeamController, ManageImportsController, ManageLotsController, ManageMediaController, WorkspaceController } from "./manage.controllers.js";
import { ManageMapper } from "./manage.mapper.js";
import { ManageReportsController } from "./reports.controller.js";
import { ReportsExportService } from "./reports.export.js";
import { ReportsService } from "./reports.service.js";

/** Auction-house workspace (tenant-scoped, permission-checked): auctions, catalogue, media, import, bidders, team. */
@Module({
  imports: [CatalogModule, TenancyModule, ParticipationModule],
  controllers: [WorkspaceController, ManageAuctionsController, ManageLotsController, ManageMediaController, ManageImportsController, ManageBiddersTeamController, ManageReportsController],
  providers: [ManageMapper, ManageAuctionsService, ManageLotsService, DashboardService, ImportService, ReportsService, ReportsExportService],
  exports: [ManageAuctionsService, ManageMapper, ReportsService],
})
export class ManageModule {}
