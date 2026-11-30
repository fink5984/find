import { Inject, Injectable, Module, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { JsonLogger } from "../../common/logger.js";
import { APP_CONFIG, type AppConfig } from "../../config/app-config.js";
import { CatalogModule } from "../catalog/catalog.module.js";
import { AccountController, LotInquiryController, ManageInquiriesController } from "./account.controllers.js";
import { AccountService } from "./account.service.js";
import { InquiriesService } from "./inquiries.service.js";
import { NotificationProjector } from "./notification-projector.js";
import { NotificationsService } from "./notifications.service.js";

/**
 * Notification scheduler: projects new events, sends "starting soon" reminders, saved-search
 * alerts and queued emails. Every step is idempotent and safe across several API instances
 * (cursor row lock, SKIP LOCKED claims, unique dedupe keys). Status is measured, never assumed.
 */
@Injectable()
export class NotificationJobs implements OnApplicationBootstrap, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  readonly status: { lastTickAt: Date | null; lastSuccessAt: Date | null; lastError: string | null; lastCreated: number } = { lastTickAt: null, lastSuccessAt: null, lastError: null, lastCreated: 0 };

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly projector: NotificationProjector,
    private readonly notifications: NotificationsService,
    private readonly logger: JsonLogger,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.jobsEnabled) return;
    // Faster than the general scheduler: bidding notifications should arrive within seconds.
    this.timer = setInterval(() => void this.tick(), Math.min(this.config.jobsIntervalMs, 5_000));
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(now = new Date()): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.status.lastTickAt = now;
    try {
      let created = await this.projector.runOnce();
      created += await this.projector.startingSoon(now);
      created += await this.projector.savedSearches(now);
      await this.notifications.deliverEmails();
      this.status.lastCreated = created;
      this.status.lastSuccessAt = new Date();
      this.status.lastError = null;
    } catch (error) {
      this.status.lastError = (error instanceof Error ? error.message : String(error)).slice(0, 200);
      this.logger.event("error", "notification_tick_failed", { error: this.status.lastError });
    } finally {
      this.running = false;
    }
  }
}

/** Phase 04.6: buyer account, notifications and lot inquiries. */
@Module({
  imports: [CatalogModule],
  controllers: [AccountController, LotInquiryController, ManageInquiriesController],
  providers: [AccountService, NotificationsService, NotificationProjector, InquiriesService, NotificationJobs],
  exports: [AccountService, NotificationsService, NotificationProjector, NotificationJobs],
})
export class AccountModule {}
