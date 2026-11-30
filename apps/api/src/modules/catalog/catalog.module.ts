import { Module } from "@nestjs/common";
import { AuctionsService } from "./auctions.service.js";
import { CatalogMapper } from "./catalog.mapper.js";
import { AuctionsController, CategoriesController, LotsController } from "./catalog.controllers.js";
import { CategoriesService } from "./categories.service.js";
import { LotsService } from "./lots.service.js";

/** Catalog domain: auctions, lots and the category taxonomy (public read side in package 01). */
@Module({
  controllers: [AuctionsController, LotsController, CategoriesController],
  providers: [AuctionsService, LotsService, CategoriesService, CatalogMapper],
  exports: [AuctionsService, CatalogMapper],
})
export class CatalogModule {}
