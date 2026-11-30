/**
 * Prepares the dedicated e2e database: `prisma migrate deploy` (never reset/drop), the idempotent
 * catalogue seed, and the development demo accounts (incl. the super admin used by the workflow
 * test). Uses TEST_DATABASE_URL only and refuses database names without "test".
 * Requires `pnpm build` (the user seeder runs from apps/api/dist).
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../../..");
const envFile = path.join(root, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const url = process.env.TEST_DATABASE_URL;
if (!url) {
  console.error("[e2e] TEST_DATABASE_URL is not set — cannot run e2e tests.");
  process.exit(1);
}
const name = new URL(url).pathname.slice(1);
if (!name.includes("test")) {
  console.error(`[e2e] Refusing to use database "${name}": its name must contain "test".`);
  process.exit(1);
}
if (!process.env.DEV_SEED_PASSWORD) {
  console.error("[e2e] DEV_SEED_PASSWORD is required (demo account password, see .env.example).");
  process.exit(1);
}

// e2e always uses LOCAL storage (same directory as the e2e API server in playwright.config.ts),
// never the developer's R2 bucket.
const env = {
  ...process.env,
  DATABASE_URL: url,
  DIRECT_DATABASE_URL: url,
  NODE_ENV: "test",
  JOBS_ENABLED: "false",
  STORAGE_DRIVER: "local",
  SEED_DEMO_CATALOG: "true",
  LOCAL_STORAGE_DIR: "../../.local/e2e-storage",
};
const steps = [
  { cwd: path.join(root, "packages/db"), args: ["exec", "prisma", "migrate", "deploy"] },
  // Leftovers of earlier e2e/integration/simulator runs (test database only).
  { cwd: path.join(root, "apps/api"), args: ["exec", "node", "dist/cli/test-db-cleanup.js"] },
  { cwd: path.join(root, "packages/db"), args: ["run", "seed"] },
  { cwd: path.join(root, "apps/api"), args: ["exec", "node", "dist/cli/seed-dev-users.js"] },
  { cwd: path.join(root, "apps/api"), args: ["exec", "node", "dist/cli/media-sync.js"] },
];
for (const step of steps) {
  const r = spawnSync("pnpm", step.args, { cwd: step.cwd, env, stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
console.warn(`[e2e] database "${name}" migrated and seeded (catalogue + demo accounts)`);
