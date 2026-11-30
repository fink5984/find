import { type DynamicModule, Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { JsonLogger } from "./common/logger.js";
import { APP_CONFIG, type AppConfig } from "./config/app-config.js";
import { DatabaseModule } from "./database/database.module.js";
import { AccountModule } from "./modules/account/account.module.js";
import { AdminModule } from "./modules/admin/admin.module.js";
import { AuctionEngineModule } from "./modules/auction-engine/auction-engine.module.js";
import { AuditModule } from "./modules/audit/audit.service.js";
import { CatalogModule } from "./modules/catalog/catalog.module.js";
import { HealthModule } from "./modules/health/health.js";
import { IdentityModule } from "./modules/identity/identity.module.js";
import { JobsModule } from "./modules/jobs/jobs.js";
import { LiveModule } from "./modules/live/live.module.js";
import { MailModule } from "./modules/mail/mail.service.js";
import { ManageModule } from "./modules/manage/manage.module.js";
import { MediaModule } from "./modules/media/media.module.js";
import { ParticipationModule } from "./modules/participation/participation.module.js";
import { SettingsModule } from "./modules/settings/settings.controllers.js";
import { TenancyModule } from "./modules/tenancy/houses.js";

/**
 * Modular monolith root.
 *  Platform: database, audit, mail, identity (auth + guards), jobs.
 *  Domains:  tenancy (houses, team, invitations), catalog (public read side), media,
 *            manage (house workspace), participation (bidder approvals), admin (platform).
 *  Package 03: auction-engine (bidding rules, commands, events/outbox, realtime fan-out).
 *  Phase 04.5: settings (typed registry, platform → house inheritance), platform administration
 *            (overview, users, categories, pricing, content, integrations), house reporting.
 * Live room, timed scheduling and settlement arrive as separate modules in later packages.
 */
@Module({})
export class AppModule {
  static register(config: AppConfig, logger: JsonLogger): DynamicModule {
    return {
      module: AppModule,
      global: true,
      imports: [
        ThrottlerModule.forRoot({
          throttlers: [{ name: "default", ttl: 60_000, limit: config.apiRateLimitPerMinute }],
          skipIf: () => !config.rateLimitEnabled,
        }),
        DatabaseModule,
        AuditModule,
        SettingsModule,
        MailModule,
        IdentityModule,
        MediaModule,
        TenancyModule,
        CatalogModule,
        ParticipationModule,
        ManageModule,
        AdminModule,
        AuctionEngineModule,
        LiveModule,
        AccountModule,
        JobsModule,
        HealthModule,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: JsonLogger, useValue: logger },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
      ],
      exports: [APP_CONFIG, JsonLogger],
    };
  }
}
