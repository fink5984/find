/**
 * Removes leftovers of earlier automated test runs from the dedicated test database
 * (TEST_DATABASE_URL only; the name must contain "test"). Used by the e2e preparation.
 */
import { createPrismaClient } from "@find/db";
import { removeTestData } from "../testing/test-data-cleanup.js";

async function main(): Promise<void> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is not set");
  const prisma = createPrismaClient({ connectionString: url });
  try {
    await removeTestData(prisma, url);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
