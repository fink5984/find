import { createPrismaClient, seedDatabase, SEED_SUMMARY } from "@find/db";
import { describe, expect, it } from "vitest";
import { hasTestDb, testDatabaseUrl } from "./helpers.js";

describe.skipIf(!hasTestDb)("seed (PostgreSQL)", () => {
  it("is idempotent: re-running produces no duplicates", async () => {
    const prisma = createPrismaClient({ connectionString: testDatabaseUrl! });
    try {
      const count = async () => ({
        houses: await prisma.auctionHouse.count(),
        auctions: await prisma.auction.count(),
        lots: await prisma.lot.count(),
        images: await prisma.lotImage.count(),
        categories: await prisma.category.count(),
      });
      const before = await count();
      const result = await seedDatabase(prisma);
      const after = await count();
      expect(after).toEqual(before);
      expect(result.lots).toBe(SEED_SUMMARY.lots);
      expect(SEED_SUMMARY.publicHouses).toBe(3);
      expect(SEED_SUMMARY.lots).toBeGreaterThanOrEqual(30);
    } finally {
      await prisma.$disconnect();
    }
  });
});
