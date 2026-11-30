/**
 * Standalone transactional-outbox worker (package 03). Runs the same OutboxDispatcher as the API
 * process, so delivery can be moved out of the API (set ENGINE_OUTBOX_ENABLED=false on the API
 * instances and run one or more of these). Several workers may run at once: claiming uses
 * FOR UPDATE SKIP LOCKED + leases and preserves per-lot order.
 *
 *   pnpm --filter @find/api outbox:worker
 */
import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "../app.module.js";
import { JsonLogger } from "../common/logger.js";
import { loadConfig } from "../config/app-config.js";
import { OutboxDispatcher } from "../modules/auction-engine/events/outbox.dispatcher.js";

async function main(): Promise<void> {
  const config = loadConfig({ ...process.env, ENGINE_OUTBOX_ENABLED: "true", ENGINE_REALTIME_ENABLED: "false", JOBS_ENABLED: "false" });
  const logger = new JsonLogger(config.logLevel);
  const app = await NestFactory.createApplicationContext(AppModule.register(config, logger), { logger });
  const dispatcher = app.get(OutboxDispatcher);
  logger.event("info", "outbox_worker_started", { workerId: dispatcher.workerId, intervalMs: config.engine.outboxIntervalMs });
  const stop = async () => {
    logger.event("info", "outbox_worker_stopping", { workerId: dispatcher.workerId });
    await app.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void stop());
  process.on("SIGTERM", () => void stop());
  dispatcher.trigger();
}

main().catch((error: unknown) => {
  new JsonLogger("error").event("error", "outbox_worker_failed", { error: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
