/**
 * Integration-test global setup.
 *
 * Uses TEST_DATABASE_URL only. Safety rules (refuses to run otherwise):
 *  - the database name must contain "test";
 *  - it must differ from DATABASE_URL.
 * Applies migrations with `prisma migrate deploy` (never reset/drop) and runs the idempotent seed.
 * If TEST_DATABASE_URL is missing the suites are SKIPPED and reported as such — never faked.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type { TestProject } from "vitest/node";
import { createPrismaClient, databaseNameFromUrl, seedDatabase } from "@find/db";
import { removeTestData } from "../src/testing/test-data-cleanup.js";

declare module "vitest" {
  export interface ProvidedContext {
    testDatabaseUrl: string | null;
  }
}

const repoRoot = path.resolve(import.meta.dirname, "../../..");

export default async function setup(project: TestProject): Promise<void> {
  const rootEnv = path.join(repoRoot, ".env");
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    console.warn("\n[integration] TEST_DATABASE_URL is not set — integration suites will be SKIPPED.\n");
    project.provide("testDatabaseUrl", null);
    return;
  }

  const name = databaseNameFromUrl(url);
  if (!name || !name.includes("test")) {
    throw new Error(`[integration] Refusing to use database "${name}": its name must contain "test".`);
  }
  if (process.env.DATABASE_URL && databaseNameFromUrl(process.env.DATABASE_URL) === name && process.env.DATABASE_URL === url) {
    throw new Error("[integration] TEST_DATABASE_URL must differ from DATABASE_URL.");
  }

  const migrate = spawnSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
    cwd: path.join(repoRoot, "packages/db"),
    env: { ...process.env, DATABASE_URL: url, DIRECT_DATABASE_URL: url },
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  if (migrate.status !== 0) {
    throw new Error(`[integration] prisma migrate deploy failed:\n${migrate.stdout}\n${migrate.stderr}`);
  }

  const prisma = createPrismaClient({ connectionString: url });
  try {
    await removeTestData(prisma, url);
    await seedDatabase(prisma, new Date(), { demoCatalog: true });
  } finally {
    await prisma.$disconnect();
  }
  console.warn(`\n[integration] migrated + seeded test database "${name}"\n`);
  project.provide("testDatabaseUrl", url);
}
