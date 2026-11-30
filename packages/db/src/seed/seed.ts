import type { PrismaClient } from "../generated/prisma/client.js";
import { auctions, categories, houses, type AuctionFixture } from "./data.js";

/** Minor-unit exponent for the currencies used by the fixtures (ISO 4217). */
const CURRENCY_EXPONENT: Record<AuctionFixture["currency"], number> = { ILS: 2, USD: 2 };

/** Placeholder SVGs are 1200×900 (4:3). */
const IMAGE_WIDTH = 1200;
const IMAGE_HEIGHT = 900;
const IMAGE_VARIANTS = ["a", "b", "c"] as const;

export interface SeedResult {
  categories: number;
  houses: number;
  auctions: number;
  lots: number;
  images: number;
}

/** Expected totals, used by tests and the seed log line. */
export const SEED_SUMMARY = {
  houses: houses.length,
  publicHouses: houses.filter((h) => h.published).length,
  auctions: auctions.length,
  lots: auctions.reduce((n, a) => n + a.lots.length, 0),
};

function toMinor(major: number, currency: AuctionFixture["currency"]): bigint {
  if (!Number.isInteger(major) || major < 0) throw new RangeError(`Fixture amount must be a non-negative integer: ${major}`);
  return BigInt(major) * 10n ** BigInt(CURRENCY_EXPONENT[currency]);
}

/** Maps the fixture's single status onto publication status + run state (package 02 model). */
function auctionStates(status: AuctionFixture["status"]) {
  switch (status) {
    case "DRAFT":
      return { publicationStatus: "DRAFT" as const, runState: "UPCOMING" as const };
    case "CANCELLED":
      return { publicationStatus: "CANCELLED" as const, runState: "UPCOMING" as const };
    case "OPEN":
      return { publicationStatus: "PUBLISHED" as const, runState: "OPEN" as const };
    case "CLOSED":
      return { publicationStatus: "PUBLISHED" as const, runState: "CLOSED" as const };
    default:
      return { publicationStatus: "PUBLISHED" as const, runState: "UPCOMING" as const };
  }
}

function atUtc(base: Date, days: number, hour: number): Date {
  const d = new Date(base);
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCHours(hour, 0, 0, 0);
  return d;
}

/**
 * Idempotent seed: upserts every fixture by its natural key. Running it repeatedly yields the
 * same rows (dates are anchored to the current UTC day). It never deletes rows it did not
 * create; the only deletions are surplus images of seeded lots.
 */
/**
 * Natural keys of every fictional marketplace record this seed creates. Used by the historical
 * import's demo-data cleanup to identify seed-originated rows exactly (never by guesswork).
 */
export const DEMO_FIXTURE_KEYS = {
  houseSlugs: houses.map((h) => h.slug),
  auctions: auctions.map((a) => ({ house: a.house, slug: a.slug, lotNumbers: a.lots.map((l) => l.lotNumber) })),
} as const;

export interface SeedOptions {
  /**
   * Seed the fictional demo marketplace (houses/auctions/lots). Default: only while no
   * authorized, published real (imported) auction house exists — so once real data has
   * replaced the demo content, re-running the seed does not bring fictional records back.
   * Test databases pass true explicitly.
   */
  demoCatalog?: boolean;
}

export async function seedDatabase(prisma: PrismaClient, now: Date = new Date(), options: SeedOptions = {}): Promise<SeedResult> {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const result: SeedResult = { categories: 0, houses: 0, auctions: 0, lots: 0, images: 0 };
  const realHouses = await prisma.auctionHouse.count({ where: { isExternalHistorical: true, rightsStatus: "AUTHORIZED", publicationStatus: "PUBLISHED" } });
  const demoCatalog = options.demoCatalog ?? realHouses === 0;

  await prisma.$transaction(
    async (tx) => {
      const categoryIds = new Map<string, string>();
      for (const c of categories) {
        const row = await tx.category.upsert({
          where: { slug: c.slug },
          create: c,
          update: { nameHe: c.nameHe, nameEn: c.nameEn, sortOrder: c.sortOrder },
          select: { id: true },
        });
        categoryIds.set(c.slug, row.id);
        result.categories++;
      }
      // Category infrastructure is always seeded; the fictional marketplace only when wanted.
      if (!demoCatalog) return;

      const houseIds = new Map<string, string>();
      for (const h of houses) {
        const data = {
          name: h.name,
          description: h.description,
          city: h.city,
          countryCode: h.countryCode,
          timezone: h.timezone,
          websiteUrl: h.websiteUrl,
          publicationStatus: h.published ? ("PUBLISHED" as const) : ("DRAFT" as const),
        };
        const row = await tx.auctionHouse.upsert({
          where: { slug: h.slug },
          create: { slug: h.slug, ...data },
          update: data,
          select: { id: true },
        });
        houseIds.set(h.slug, row.id);
        result.houses++;
      }

      for (const a of auctions) {
        const houseId = houseIds.get(a.house);
        if (!houseId) throw new Error(`Unknown house in fixture: ${a.house}`);
        const data = {
          title: a.title,
          description: a.description,
          format: a.format,
          ...auctionStates(a.status),
          publishedAt: a.status === "DRAFT" || a.status === "CANCELLED" ? null : atUtc(today, -14, 9),
          buyerPremiumBps: a.currency === "USD" ? 2500 : 2000,
          taxRateBps: a.currency === "ILS" ? 1800 : 0,
          startsAt: atUtc(today, a.startDays, a.startHourUtc),
          endsAt: a.endDays === undefined ? null : atUtc(today, a.endDays, a.endHourUtc ?? 0),
          timezone: a.timezone,
          currency: a.currency,
          location: a.location,
        };
        const auction = await tx.auction.upsert({
          where: { houseId_slug: { houseId, slug: a.slug } },
          create: { houseId, slug: a.slug, ...data },
          update: data,
          select: { id: true },
        });
        result.auctions++;

        for (const [index, l] of a.lots.entries()) {
          const categoryId = l.category ? categoryIds.get(l.category) : undefined;
          if (l.category && !categoryId) throw new Error(`Unknown category in fixture: ${l.category}`);
          const lotData = {
            sortOrder: (index + 1) * 10,
            title: l.title,
            description: l.description,
            categoryId: categoryId ?? null,
            startingPriceMinor: toMinor(l.start, a.currency),
            estimateLowMinor: l.estimate ? toMinor(l.estimate[0], a.currency) : null,
            estimateHighMinor: l.estimate ? toMinor(l.estimate[1], a.currency) : null,
            status: l.status ?? (a.status === "OPEN" ? ("OPEN" as const) : ("QUEUED" as const)),
            publicationStatus: l.draft ? ("DRAFT" as const) : ("PUBLISHED" as const),
            publishedAt: l.draft ? null : atUtc(today, -14, 9),
          };
          const lot = await tx.lot.upsert({
            where: { auctionId_lotNumber: { auctionId: auction.id, lotNumber: l.lotNumber } },
            create: { houseId, auctionId: auction.id, lotNumber: l.lotNumber, ...lotData },
            update: lotData,
            select: { id: true },
          });
          result.lots++;

          const imageCount = Math.min(Math.max(l.images ?? 1, 1), IMAGE_VARIANTS.length);
          for (let position = 0; position < imageCount; position++) {
            const storageKey = `u/seed/${l.kind}-${IMAGE_VARIANTS[position]}.svg`; // uploaded by `pnpm media:sync`
            const imageData = {
              storageKey,
              width: IMAGE_WIDTH,
              height: IMAGE_HEIGHT,
              altText: position === 0 ? l.title : `${l.title} (${position + 1})`,
            };
            await tx.lotImage.upsert({
              where: { lotId_position: { lotId: lot.id, position } },
              create: { houseId, lotId: lot.id, position, ...imageData },
              update: imageData,
            });
            result.images++;
          }
          await tx.lotImage.deleteMany({ where: { lotId: lot.id, position: { gte: imageCount } } });
        }
      }
    },
    { timeout: 60_000, maxWait: 10_000 },
  );

  return result;
}
