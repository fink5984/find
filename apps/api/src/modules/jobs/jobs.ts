import { Controller, Get, Inject, Injectable, Module, type OnApplicationBootstrap, type OnModuleDestroy, Query } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import type { CapturedEmailDto } from "@find/contracts";
import { notFound } from "../../common/errors.js";
import { JsonLogger } from "../../common/logger.js";
import { APP_CONFIG, type AppConfig } from "../../config/app-config.js";
import { PrismaService } from "../../database/prisma.service.js";
import { ManageAuctionsService } from "../manage/auctions.manage.service.js";
import { ManageModule } from "../manage/manage.module.js";
import { TenancyModule } from "../tenancy/houses.js";
import { MediaService } from "../media/media.service.js";
import { TeamService } from "../tenancy/team.service.js";

/**
 * In-process scheduler (package 02). Each job is idempotent and safe to run concurrently on
 * several API instances (conditional updates). Moves to the worker process when it exists.
 */
@Injectable()
export class JobsService implements OnApplicationBootstrap, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private lastCleanup = 0;
  /** Measured status of this instance's scheduler (Phase 04.5 system health; never fabricated). */
  readonly status: { lastTickAt: Date | null; lastSuccessAt: Date | null; lastError: string | null } = { lastTickAt: null, lastSuccessAt: null, lastError: null };

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly auctions: ManageAuctionsService,
    private readonly media: MediaService,
    private readonly team: TeamService,
    private readonly logger: JsonLogger,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.jobsEnabled) return;
    this.timer = setInterval(() => void this.tick(), this.config.jobsIntervalMs);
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
      const published = await this.auctions.publishDue(now);
      if (published) this.logger.event("info", "scheduled_publication", { published });
      await this.team.expireInvitations(now);
      if (now.getTime() - this.lastCleanup > 60 * 60_000) {
        this.lastCleanup = now.getTime();
        await this.media.cleanup(now);
      }
      this.status.lastSuccessAt = new Date();
      this.status.lastError = null;
    } catch (error) {
      this.status.lastError = (error instanceof Error ? error.message : String(error)).slice(0, 200);
      this.logger.event("error", "job_tick_failed", { error: error instanceof Error ? error.message : String(error) });
    } finally {
      this.running = false;
    }
  }
}

/** Development-only captured mailbox (404 unless DEV_TOOLS_ENABLED and not production). */
@ApiExcludeController()
@Controller("dev")
export class DevController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
  ) {}

  @Get("mailbox")
  async mailbox(@Query("to") to?: string): Promise<CapturedEmailDto[]> {
    if (!this.config.devToolsEnabled) throw notFound("Route");
    const rows = await this.prisma.client.outboundEmail.findMany({
      where: { status: "CAPTURED", ...(to ? { toAddress: to.trim().toLowerCase() } : {}) },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    return rows.map((r) => ({ id: r.id, to: r.toAddress, template: r.template, subject: r.subject, bodyText: r.bodyText, createdAt: r.createdAt.toISOString() }));
  }
}

@Module({ imports: [ManageModule, TenancyModule], providers: [JobsService], controllers: [DevController], exports: [JobsService] })
export class JobsModule {}
