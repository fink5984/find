import { existsSync } from "node:fs";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

/**
 * E2E smoke tests run against an isolated stack:
 *   API  → http://localhost:4100  (DATABASE_URL = TEST_DATABASE_URL, migrated + seeded by e2e/prepare-db.mjs)
 *   Web  → http://localhost:3100  (production build, API_INTERNAL_URL → :4100)
 * so they never touch the development database or dev servers. Requires `pnpm build` first.
 */
// Playwright runs from apps/web.
const rootEnv = path.resolve(process.cwd(), "../../.env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const CI = Boolean(process.env.CI);
const API_PORT = 4100;
const WEB_PORT = 3100;
const testDb = process.env.TEST_DATABASE_URL;
if (!testDb) throw new Error("TEST_DATABASE_URL is required for e2e tests (see .env.example).");

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  // Each page is server-rendered against the API; cap parallelism so a loaded dev machine
  // does not turn timing into false failures.
  workers: CI ? 2 : 4,
  expect: { timeout: 10_000 },
  reporter: CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop", testIgnore: /workflow\.spec\.ts/, use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "mobile-390", testIgnore: /workflow\.spec\.ts/, use: { ...devices["Desktop Chrome"], viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 } },
    // The end-to-end workflow publishes a new house and opens bidding; it runs after the
    // read-only suites so their catalogue counts never see its data mid-run (cleaned up by
    // e2e/prepare-db.mjs before the next run).
    { name: "workflow", testMatch: /workflow\.spec\.ts/, dependencies: ["desktop", "mobile-390"], use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: [
    {
      command: "node ../api/dist/main.js",
      url: `http://localhost:${API_PORT}/api/v1/health/ready`,
      reuseExistingServer: !CI,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
      env: {
        NODE_ENV: "test",
        API_PORT: String(API_PORT),
        DATABASE_URL: testDb,
        WEB_ORIGIN: `http://localhost:${WEB_PORT}`,
        PUBLIC_WEB_URL: `http://localhost:${WEB_PORT}`,
        MEDIA_BASE_URL: "/media",
        LOG_LEVEL: "warn",
        MAIL_TRANSPORT: "capture",
        DEV_TOOLS_ENABLED: "true",
        STORAGE_DRIVER: "local",
        LOCAL_STORAGE_DIR: "../../.local/e2e-storage",
        // Every browser request arrives via the local proxy (one IP); rate limiting is covered by
        // the API integration tests instead.
        RATE_LIMIT_ENABLED: "false",
        JOBS_ENABLED: "true",
      },
    },
    {
      command: `pnpm exec next start --port ${WEB_PORT}`,
      url: `http://localhost:${WEB_PORT}/he`,
      reuseExistingServer: !CI,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
      env: { API_INTERNAL_URL: `http://localhost:${API_PORT}` },
    },
  ],
});
