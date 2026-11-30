/**
 * `pnpm media:sync` — prepares the configured object storage (local or S3/R2):
 *  1. uploads the seed placeholder images (apps/web/public/media/placeholders/*.svg) to the
 *     PUBLIC storage under `u/seed/` — the keys the seed data references;
 *  2. S3/R2 only: sets the private bucket's CORS so browsers on WEB_ORIGIN / PUBLIC_WEB_URL
 *     can PUT presigned uploads directly.
 * Idempotent. Prints keys and counts only, never credentials.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { loadConfig } from "../config/app-config.js";
import { createStorage, S3StorageDriver } from "../modules/media/storage.js";

export const SEED_MEDIA_PREFIX = "u/seed/";

async function main(): Promise<void> {
  const config = loadConfig({ ...process.env, JOBS_ENABLED: "false" });
  const storage = createStorage(config);
  const dir = path.resolve(import.meta.dirname, "../../../web/public/media/placeholders");

  const files = (await readdir(dir)).filter((f) => /^[a-z0-9-]+\.svg$/.test(f));
  for (const file of files) {
    await storage.write(`${SEED_MEDIA_PREFIX}${file}`, "public", await readFile(path.join(dir, file)), "image/svg+xml");
  }
  console.warn(`[media:sync] ${files.length} seed images → ${storage.kind} storage (${SEED_MEDIA_PREFIX}*)`);

  if (storage instanceof S3StorageDriver) {
    const origins = [...new Set([...config.webOrigins, config.publicWebUrl])];
    await storage.allowBrowserUploads(origins);
    console.warn(`[media:sync] bucket CORS: PUT allowed from ${origins.join(", ")}`);
  }
}

main().catch((error: unknown) => {
  console.error(`[media:sync] failed: ${(error as Error).name}: ${(error as Error).message}`);
  process.exit(1);
});
