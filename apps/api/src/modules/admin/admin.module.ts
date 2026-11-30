import { LiveModule } from "../live/live.module.js";
import { Module } from "@nestjs/common";
import { AuctionEngineModule } from "../auction-engine/auction-engine.module.js";
import { CatalogModule } from "../catalog/catalog.module.js";
import { JobsModule } from "../jobs/jobs.js";
import { ManageModule } from "../manage/manage.module.js";
import { TenancyModule } from "../tenancy/houses.js";
import { AdminController } from "./admin.controller.js";
import { AdminService } from "./admin.service.js";
import { PlatformAssetsService } from "./assets.service.js";
import { AdminCategoriesService } from "./categories.service.js";
import { ContentService } from "./content.service.js";
import { OverviewService } from "./overview.service.js";
import { AdminCategoriesController, AdminContentController, AdminPricingController, AdminSystemController, AdminUsersController, PublicContentController } from "./platform.controllers.js";
import { PricingService } from "./pricing.service.js";
import { SystemService } from "./system.service.js";
import { AdminUsersService } from "./users.service.js";

/**
 * Platform administration (Phase 04.5). Every endpoint is guarded by PlatformPermissionGuard with
 * an explicit platform permission. Administrators never become house members; house workspaces
 * stay member-only (no impersonation).
 */
@Module({
  imports: [TenancyModule, ManageModule, CatalogModule, AuctionEngineModule, JobsModule, LiveModule],
  controllers: [AdminController, AdminUsersController, AdminCategoriesController, AdminPricingController, AdminContentController, PublicContentController, AdminSystemController],
  providers: [AdminService, OverviewService, AdminUsersService, AdminCategoriesService, PricingService, ContentService, PlatformAssetsService, SystemService],
  exports: [PricingService],
})
export class AdminModule {}
