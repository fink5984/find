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
import { createPrismaClient, databaseNameFromUrl, seedDatabase, type PrismaClient } from "@find/db";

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
    await removeTestData(prisma);
    await seedDatabase(prisma, new Date(), { demoCatalog: true });
  } finally {
    await prisma.$disconnect();
  }
  console.warn(`\n[integration] migrated + seeded test database "${name}"\n`);
  project.provide("testDatabaseUrl", url);
}

/**
 * Removes data created by earlier test runs (houses with the "t-" slug prefix and users with
 * @test.example addresses). ONLY ever called against the dedicated test database checked above.
 * Seed fixtures are never touched.
 */
async function removeTestData(prisma: PrismaClient): Promise<void> {
  const houses = (await prisma.auctionHouse.findMany({ where: { slug: { startsWith: "t-" } }, select: { id: true } })).map((h) => h.id);
  const users = (await prisma.user.findMany({ where: { email: { endsWith: "@test.example" } }, select: { id: true } })).map((u) => u.id);
  await prisma.$transaction(
    async (tx) => {
      const houseOrUser = { OR: [{ houseId: { in: houses } }, { userId: { in: users } }] };
      await tx.bidderRegistrationEvent.deleteMany({ where: { registration: houseOrUser } });
      await tx.bidderRegistration.deleteMany({ where: houseOrUser });
      if (houses.length) {
        const h = { houseId: { in: houses } };
        await tx.lotImage.deleteMany({ where: h });
        await tx.lot.deleteMany({ where: h });
        await tx.catalogImport.deleteMany({ where: h });
        await tx.auctionPublicationEvent.deleteMany({ where: h });
        await tx.auction.deleteMany({ where: h });
        await tx.mediaAsset.deleteMany({ where: h });
        await tx.houseInvitation.deleteMany({ where: h });
        await tx.houseMembership.deleteMany({ where: h });
        await tx.auctionHouse.deleteMany({ where: { id: { in: houses } } });
      }
      if (users.length) {
        await tx.houseMembership.deleteMany({ where: { userId: { in: users } } });
        await tx.user.deleteMany({ where: { id: { in: users } } });
      }
      await tx.outboundEmail.deleteMany({ where: { toAddress: { endsWith: "@test.example" } } });
      // Import tracking rows written by the historical-import integration tests.
      await tx.historicalImportJob.deleteMany({ where: { sourceProvider: "test-feed" } });
    },
    { timeout: 120_000 },
  );
}
