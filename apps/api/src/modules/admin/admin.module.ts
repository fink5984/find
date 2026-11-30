import { Module } from "@nestjs/common";
import { ManageModule } from "../manage/manage.module.js";
import { TenancyModule } from "../tenancy/houses.js";
import { AdminController } from "./admin.controller.js";
import { AdminService } from "./admin.service.js";

/** Platform administration (SUPER_ADMIN only). */
@Module({ imports: [TenancyModule, ManageModule], controllers: [AdminController], providers: [AdminService] })
export class AdminModule {}
