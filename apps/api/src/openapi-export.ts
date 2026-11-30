/**
 * Writes the OpenAPI document to docs/api/openapi.json (`pnpm --filter @find/api openapi`).
 * Builds the app without listening; requires a DATABASE_URL-shaped value but no live DB.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createApp } from "./app.factory.js";
import { JsonLogger } from "./common/logger.js";
import { loadConfig } from "./config/app-config.js";
import { buildOpenApiDocument } from "./openapi/setup.js";

async function main(): Promise<void> {
  const config = loadConfig({
    ...process.env,
    DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://unused@localhost:5432/unused",
    API_DOCS_ENABLED: "false",
    // Building the document must not touch any database: no listener, dispatcher or jobs.
    ENGINE_REALTIME_ENABLED: "false",
    ENGINE_OUTBOX_ENABLED: "false",
    JOBS_ENABLED: "false",
  });
  const app = await createApp(config, new JsonLogger("warn"));
  await app.init();
  const document = buildOpenApiDocument(app);
  const out = path.resolve(import.meta.dirname, "../../../docs/api/openapi.json");
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(document, null, 2) + "\n");
  await app.close();
  console.warn(`OpenAPI written to ${path.relative(process.cwd(), out)}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
