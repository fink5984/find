import { Inject, Injectable, type OnModuleDestroy } from "@nestjs/common";
import { createPrismaClient, type PrismaClient } from "@find/db";
import { APP_CONFIG, type AppConfig } from "../config/app-config.js";
import { JsonLogger } from "../common/logger.js";

/** Owns the single PrismaClient (connection pool) for the process. */
@Injectable()
export class PrismaService implements OnModuleDestroy {
  readonly client: PrismaClient;

  constructor(@Inject(APP_CONFIG) config: AppConfig, logger: JsonLogger) {
    this.client = createPrismaClient({
      connectionString: config.databaseUrl,
      poolMax: config.databasePoolMax,
      onLog: (level, message) => logger.event(level, "prisma", { detail: message }),
    });
  }

  /** Readiness probe: true when a trivial query succeeds. */
  async ping(): Promise<boolean> {
    try {
      await this.client.$queryRaw`SELECT 1`;
      return true;
    } catch {
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.$disconnect();
  }
}
