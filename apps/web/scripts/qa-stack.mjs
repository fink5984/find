/**
 * Visual-QA stack (Phase 04.7), alongside the normal dev servers:
 *   API  :4100 — the current API build, background jobs OFF (browsing only)
 *   Web  :3300 — `next dev` with its own build folder (.next-qa)
 * Database: QA_DATABASE_URL, or TEST_DATABASE_URL when QA_DB=test. Run from apps/web after
 * `pnpm --filter @find/api build`:  node scripts/qa-stack.mjs
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const rootEnv = path.resolve(process.cwd(), "../../.env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const db = process.env.QA_DB === "test" ? process.env.TEST_DATABASE_URL : process.env.DATABASE_URL;
if (!db) throw new Error("No database URL configured");

// Machines behind TLS inspection: trust the Windows root store exported to .local (optional).
const roots = path.resolve(process.cwd(), "../../.local/windows-roots.pem");

const api = spawn(process.execPath, ["dist/main.js"], {
  cwd: path.resolve(process.cwd(), "../api"),
  stdio: "inherit",
  env: {
    ...process.env,
    ...(existsSync(roots) ? { NODE_EXTRA_CA_CERTS: roots } : {}),
    API_PORT: "4100",
    DATABASE_URL: db,
    WEB_ORIGIN: "http://localhost:3300",
    PUBLIC_WEB_URL: "http://localhost:3300",
    JOBS_ENABLED: "false",
    RATE_LIMIT_ENABLED: "false",
    LOG_LEVEL: "warn",
    MAIL_TRANSPORT: "capture",
  },
});
const web = spawn("pnpm exec next dev --port 3300", {
  stdio: "inherit",
  shell: true,
  env: { ...process.env, API_INTERNAL_URL: "http://localhost:4100", NEXT_DIST_DIR: ".next-qa" },
});
const stop = () => {
  api.kill();
  web.kill();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
api.on("exit", stop);
web.on("exit", stop);
