import { Inject, Injectable, Module, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { JsonLogger } from "../../common/logger.js";
import { APP_CONFIG, type AppConfig } from "../../config/app-config.js";
import { AuctionEngineModule } from "../auction-engine/auction-engine.module.js";
import { MediaModule } from "../media/media.module.js";
import { HallDisplayController, ManageLiveController, PublicLiveController } from "./api/live.controllers.js";
import { BroadcastService } from "./application/broadcast.service.js";
import { LiveCommandService } from "./application/live-commands.service.js";
import { LiveQueries } from "./application/live-queries.service.js";
import { LiveSessionService } from "./application/live-session.service.js";
import { LiveStaffView } from "./application/live-staff-view.service.js";
import { LiveStats } from "./application/live-stats.js";
import { LiveHub } from "./events/live-hub.js";
import { createMediaProvider, MEDIA_PROVIDER } from "./media/media-provider.js";

/**
 * Background work of the live studio (per instance, idempotent across instances):
 *   - configured automatic next-lot progression (deterministic idempotency keys),
 *   - broadcast reconciliation with the media provider (status, unauthorised publishers, viewers),
 *   - the explicit broadcast-failure policy.
 */
@Injectable()
export class LiveJobs implements OnApplicationBootstrap, OnModuleDestroy {
  private timers: NodeJS.Timeout[] = [];
  private busy = { advance: false, media: false };

  constructor(
    private readonly commands: LiveCommandService,
    private readonly broadcast: BroadcastService,
    private readonly logger: JsonLogger,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.jobsEnabled) return;
    this.timers.push(setInterval(() => void this.advance(), 1_000).unref());
    this.timers.push(setInterval(() => void this.media(), 5_000).unref());
  }

  onModuleDestroy(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  private async advance(): Promise<void> {
    if (this.busy.advance) return;
    this.busy.advance = true;
    try {
      await this.commands.autoAdvanceDue();
    } catch (error) {
      this.logger.event("warn", "live_auto_advance_failed", { error: error instanceof Error ? error.name : "unknown" });
    } finally {
      this.busy.advance = false;
    }
  }

  private async media(): Promise<void> {
    if (this.busy.media) return;
    this.busy.media = true;
    try {
      await this.broadcast.reconcileAll();
      await this.broadcast.applyFailurePolicies();
    } catch (error) {
      this.logger.event("warn", "live_media_job_failed", { error: error instanceof Error ? error.name : "unknown" });
    } finally {
      this.busy.media = false;
    }
  }
}

/**
 * Live auction studio (package 04): sessions, operator control, queue, floor/telephone bidding,
 * broadcasting and hall displays. Uses the Phase 03 engine for everything financial.
 */
@Module({
  imports: [AuctionEngineModule, MediaModule],
  controllers: [PublicLiveController, ManageLiveController, HallDisplayController],
  providers: [
    { provide: MEDIA_PROVIDER, inject: [APP_CONFIG], useFactory: (config: AppConfig) => createMediaProvider(config.live) },
    LiveHub,
    LiveQueries,
    LiveCommandService,
    LiveSessionService,
    LiveStaffView,
    BroadcastService,
    LiveJobs,
    LiveStats,
  ],
  exports: [LiveQueries, BroadcastService, LiveHub, LiveCommandService, LiveSessionService, LiveStats, MEDIA_PROVIDER],
})
export class LiveModule {}
