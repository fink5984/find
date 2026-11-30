/**
 * `pnpm db:seed` — idempotent illustrative seed (see src/seed/data.ts).
 * Reads DATABASE_URL from the environment or the repository-root .env.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { createPrismaClient, databaseNameFromUrl, seedDatabase } from "../src/index.js";

const rootEnv = path.resolve(import.meta.dirname, "../../../.env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is not set. Copy .env.example to .env and configure it.");
    process.exit(1);
  }
  const prisma = createPrismaClient({ connectionString: url });
  try {
    // SEED_DEMO_CATALOG=true|false overrides the default (see SeedOptions.demoCatalog).
    const flag = process.env.SEED_DEMO_CATALOG;
    const result = await seedDatabase(prisma, new Date(), { demoCatalog: flag === undefined ? undefined : flag === "true" });
    // Log the database *name* only — never the URL (it contains credentials).
    console.warn(`[seed] ${databaseNameFromUrl(url)}: ${JSON.stringify(result)}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error("[seed] failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
