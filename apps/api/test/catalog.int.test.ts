import { type INestApplication } from "@nestjs/common";
import type { AuctionDetailDto, AuctionSummaryDto, CategoryDto, HouseDetailDto, HouseSummaryDto, LotDetailDto, LotSummaryDto, PageDto } from "@find/contracts";
import request from "supertest";
import type TestAgent from "supertest/lib/agent.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectKeys, createTestApp, FORBIDDEN_KEYS, hasTestDb } from "./helpers.js";

const V1 = "/api/v1";

describe.skipIf(!hasTestDb)("public catalogue API (PostgreSQL)", () => {
  let app: INestApplication;
  let api: TestAgent;

  beforeAll(async () => {
    app = await createTestApp();
    api = request(app.getHttpServer());
  });
  afterAll(async () => {
    await app?.close();
  });

  const get = async <T>(path: string, status = 200): Promise<T> => {
    const res = await api.get(`${V1}${path}`);
    expect(res.status, `${path} → ${JSON.stringify(res.body)}`).toBe(status);
    return res.body as T;
  };

  /* ---------------- health ---------------- */

  it("reports liveness and DB readiness", async () => {
    expect(await get("/health")).toEqual({ status: "ok" });
    expect(await get("/health/ready")).toEqual({ status: "ready", checks: { database: "up" } });
  });

  /* ---------------- draft exclusion ---------------- */

  describe("draft exclusion", () => {
    it("lists only published houses", async () => {
      const page = await get<PageDto<HouseSummaryDto>>("/houses");
      expect(page.items.map((h) => h.slug).sort()).toEqual(["beit-arava", "northlight-auctions", "shaked-rare-books"]);
      await get("/houses/draft-house-preview", 404);
    });

    it("never lists DRAFT/CANCELLED auctions or auctions of draft houses", async () => {
      const all = await get<PageDto<AuctionSummaryDto>>("/auctions?when=all&pageSize=60");
      const slugs = all.items.map((a) => `${a.house.slug}/${a.slug}`);
      expect(slugs).toHaveLength(5);
      expect(slugs).not.toContain("beit-arava/spring-2027-preview");
      expect(slugs).not.toContain("shaked-rare-books/cancelled-sale");
      expect(slugs).not.toContain("draft-house-preview/secret-preview");
      await get("/houses/beit-arava/auctions/spring-2027-preview", 404);
      await get("/houses/shaked-rare-books/auctions/cancelled-sale", 404);
      await get("/houses/draft-house-preview/auctions/secret-preview", 404);
      await get("/houses/beit-arava/auctions/spring-2027-preview/lots", 404);
    });

    it("never returns draft lots or lots of hidden auctions/houses", async () => {
      const all = await get<PageDto<LotSummaryDto>>("/lots?pageSize=60");
      expect(all.total).toBe(33);
      const keys = all.items.map((l) => `${l.house.slug}/${l.auction.slug}/${l.lotNumber}`);
      expect(keys).not.toContain("beit-arava/highlights-2026/9");
      expect(keys.some((k) => k.startsWith("beit-arava/spring-2027-preview/"))).toBe(false);
      expect(keys.some((k) => k.startsWith("draft-house-preview/"))).toBe(false);
      await get("/houses/beit-arava/auctions/highlights-2026/lots/9", 404);
      await get("/houses/beit-arava/auctions/spring-2027-preview/lots/1", 404);
      await get("/houses/draft-house-preview/auctions/secret-preview/lots/1", 404);
    });

    it("excludes drafts from aggregate counts", async () => {
      const categories = await get<CategoryDto[]>("/categories");
      const total = categories.reduce((n, c) => n + c.lotCount, 0);
      expect(total).toBe(33);
      for (const c of categories) {
        const page = await get<PageDto<LotSummaryDto>>(`/lots?category=${c.slug}&pageSize=1`);
        expect(page.total, c.slug).toBe(c.lotCount);
      }
      const auction = await get<AuctionDetailDto>("/houses/beit-arava/auctions/highlights-2026");
      expect(auction.lotCount).toBe(10); // 11 rows, 1 draft
      const house = await get<HouseDetailDto>("/houses/beit-arava");
      expect(house.auctionCount).toBe(2); // the draft auction is not counted
    });
  });

  /* ---------------- tenant scoping / mismatches ---------------- */

  describe("house / auction / lot scoping", () => {
    it("resolves the same auction slug independently per house", async () => {
      const a = await get<AuctionDetailDto>("/houses/beit-arava/auctions/highlights-2026");
      const b = await get<AuctionDetailDto>("/houses/northlight-auctions/auctions/highlights-2026");
      expect(a.house.slug).toBe("beit-arava");
      expect(b.house.slug).toBe("northlight-auctions");
      expect(a.title).not.toBe(b.title);
      expect(a.currency).toBe("ILS");
      expect(b.currency).toBe("USD");
    });

    it("404s when house, auction and lot do not belong together", async () => {
      // lot 4A exists only in beit-arava/highlights-2026
      await get<LotDetailDto>("/houses/beit-arava/auctions/highlights-2026/lots/4A");
      await get("/houses/northlight-auctions/auctions/highlights-2026/lots/4A", 404);
      await get("/houses/beit-arava/auctions/judaica-december/lots/4A", 404);
      // auction exists, but under another house
      await get("/houses/shaked-rare-books/auctions/highlights-2026", 404);
      await get("/houses/shaked-rare-books/auctions/judaica-december/lots", 404);
      // lot "1" exists in both same-slug auctions and must resolve to each house's own lot
      const beit = await get<LotDetailDto>("/houses/beit-arava/auctions/highlights-2026/lots/1");
      const north = await get<LotDetailDto>("/houses/northlight-auctions/auctions/highlights-2026/lots/1");
      expect(beit.house.slug).toBe("beit-arava");
      expect(north.house.slug).toBe("northlight-auctions");
      expect(beit.startingPrice.currency).toBe("ILS");
      expect(north.startingPrice.currency).toBe("USD");
    });

    it("404s for unknown and malformed identifiers without leaking internals", async () => {
      const res = await api.get(`${V1}/houses/no-such-house`);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: { code: "NOT_FOUND", message: "House not found", requestId: expect.any(String) } });
      expect(res.headers["x-request-id"]).toBe(res.body.error.requestId);
      await get("/houses/Bad%20Slug", 404);
      await get("/houses/beit-arava/auctions/highlights-2026/lots/..%2F1", 404);
      await get("/no-such-route", 404);
    });

    it("rejects a lot attached to another house's auction at the database level", async () => {
      const { createPrismaClient } = await import("@find/db");
      const { testDatabaseUrl } = await import("./helpers.js");
      const prisma = createPrismaClient({ connectionString: testDatabaseUrl! });
      try {
        const other = await prisma.auctionHouse.findUniqueOrThrow({ where: { slug: "northlight-auctions" }, select: { id: true } });
        const auction = await prisma.auction.findFirstOrThrow({ where: { slug: "judaica-december" }, select: { id: true } });
        await expect(
          prisma.lot.create({
            data: { houseId: other.id, auctionId: auction.id, lotNumber: "999", sortOrder: 9990, title: "x", startingPriceMinor: 1n },
          }),
        ).rejects.toThrow();
        await expect(
          prisma.lot.create({
            data: { houseId: other.id, auctionId: (await prisma.auction.findFirstOrThrow({ where: { houseId: other.id }, select: { id: true } })).id, lotNumber: "24-B", sortOrder: 9991, title: "x", startingPriceMinor: 1n },
          }),
        ).rejects.toThrow();
      } finally {
        await prisma.$disconnect();
      }
    });
  });

  /* ---------------- lots, search, pagination ---------------- */

  describe("lots", () => {
    it("returns lot detail with money as minor-unit strings and ordered images", async () => {
      const lot = await get<LotDetailDto>("/houses/beit-arava/auctions/highlights-2026/lots/4a");
      expect(lot.lotNumber).toBe("4A");
      expect(lot.startingPrice).toEqual({ amountMinor: "90000", currency: "ILS" });
      expect(lot.previousLotNumber).toBe("4");
      expect(lot.nextLotNumber).toBe("5");
      const painting = await get<LotDetailDto>("/houses/beit-arava/auctions/highlights-2026/lots/3");
      expect(painting.images.map((i) => i.url)).toEqual([
        "/media/u/seed/painting-a.svg",
        "/media/u/seed/painting-b.svg",
        "/media/u/seed/painting-c.svg",
      ]);
      // neighbours skip the draft lot 9
      const lot8 = await get<LotDetailDto>("/houses/beit-arava/auctions/highlights-2026/lots/8");
      expect(lot8.nextLotNumber).toBe("10");
    });

    it("shows withdrawn lots with their status", async () => {
      const lot = await get<LotDetailDto>("/houses/beit-arava/auctions/highlights-2026/lots/10");
      expect(lot.status).toBe("WITHDRAWN");
    });

    it("paginates an auction catalogue deterministically", async () => {
      const p1 = await get<PageDto<LotSummaryDto>>("/houses/beit-arava/auctions/highlights-2026/lots?pageSize=4&page=1");
      const p2 = await get<PageDto<LotSummaryDto>>("/houses/beit-arava/auctions/highlights-2026/lots?pageSize=4&page=2");
      const p3 = await get<PageDto<LotSummaryDto>>("/houses/beit-arava/auctions/highlights-2026/lots?pageSize=4&page=3");
      expect(p1).toMatchObject({ page: 1, pageSize: 4, total: 10, totalPages: 3 });
      expect([...p1.items, ...p2.items, ...p3.items].map((l) => l.lotNumber)).toEqual(["1", "2", "3", "4", "4A", "5", "6", "7", "8", "10"]);
      const beyond = await get<PageDto<LotSummaryDto>>("/houses/beit-arava/auctions/highlights-2026/lots?pageSize=4&page=9");
      expect(beyond.items).toEqual([]);
    });

    it("searches title/description (Hebrew and English) and exact lot numbers", async () => {
      const he = await get<PageDto<LotSummaryDto>>(`/lots?q=${encodeURIComponent("קרמיקה")}`);
      expect(he.total).toBeGreaterThan(0);
      expect(he.items.every((l) => l.title.includes("קרמיקה") || l.category?.slug === "ceramics-glass")).toBe(true);
      const en = await get<PageDto<LotSummaryDto>>("/lots?q=WATCH");
      expect(en.items.map((l) => l.title)).toEqual(expect.arrayContaining(["Engraved pocket watch"]));
      const num = await get<PageDto<LotSummaryDto>>("/lots?q=4a");
      expect(num.items.map((l) => l.lotNumber)).toContain("4A");
    });

    it("treats LIKE wildcards in queries literally", async () => {
      expect((await get<PageDto<LotSummaryDto>>("/lots?q=%25")).total).toBe(0);
      expect((await get<PageDto<LotSummaryDto>>("/lots?q=_")).total).toBe(0);
      expect((await get<PageDto<LotSummaryDto>>("/lots?q=Gold_tone")).total).toBe(0);
      expect((await get<PageDto<LotSummaryDto>>("/lots?q=Gold-tone")).total).toBe(1);
    });

    it("filters by category, house and time window", async () => {
      const watches = await get<PageDto<LotSummaryDto>>("/lots?category=watches-jewelry&pageSize=60");
      expect(watches.total).toBe(6);
      expect(watches.items.every((l) => l.category?.slug === "watches-jewelry")).toBe(true);
      const shaked = await get<PageDto<LotSummaryDto>>("/lots?house=shaked-rare-books&pageSize=60");
      expect(shaked.total).toBe(7);
      const past = await get<PageDto<LotSummaryDto>>("/lots?when=past&pageSize=60");
      expect(past.total).toBe(4);
      expect(past.items.every((l) => l.auction.status === "CLOSED")).toBe(true);
      const upcoming = await get<PageDto<LotSummaryDto>>("/lots?when=upcoming&pageSize=60");
      expect(upcoming.total).toBe(29);
      const none = await get<PageDto<LotSummaryDto>>("/lots?category=no-such-category");
      expect(none.total).toBe(0);
    });

    it("sorts by price within currency", async () => {
      const asc = await get<PageDto<LotSummaryDto>>("/lots?sort=price_asc&pageSize=60&house=beit-arava");
      const amounts = asc.items.map((l) => BigInt(l.startingPrice.amountMinor));
      expect([...amounts].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual(amounts);
      const desc = await get<PageDto<LotSummaryDto>>("/lots?sort=price_desc&pageSize=60&house=beit-arava");
      expect(desc.items[0]!.startingPrice.amountMinor).toBe(amounts.at(-1)!.toString());
    });
  });

  /* ---------------- validation ---------------- */

  describe("input validation", () => {
    it.each([
      "/lots?page=0",
      "/lots?page=501",
      "/lots?pageSize=61",
      "/lots?pageSize=-1",
      "/lots?sort=title",
      "/lots?when=soon",
      "/lots?category=BAD%20SLUG",
      `/lots?q=${"x".repeat(101)}`,
      "/lots?q=a&q=b",
      "/lots?unknown=1",
      "/auctions?sort=random",
      "/houses?pageSize=1000",
      "/houses/beit-arava/auctions/highlights-2026/lots?sort=drop",
    ])("400 for %s", async (path) => {
      const body = await get<{ error: { code: string; details: unknown[] } }>(path, 400);
      expect(body.error.code).toBe("VALIDATION_FAILED");
      expect(body.error.details.length).toBeGreaterThan(0);
    });
  });

  /* ---------------- DTO hygiene ---------------- */

  it("never exposes internal fields in any public response", async () => {
    const bodies = await Promise.all([
      get("/houses"),
      get("/houses/beit-arava"),
      get("/auctions?when=all"),
      get("/houses/beit-arava/auctions/highlights-2026"),
      get("/houses/beit-arava/auctions/highlights-2026/lots"),
      get("/houses/beit-arava/auctions/highlights-2026/lots/3"),
      get("/lots?pageSize=60"),
      get("/categories"),
    ]);
    const keys = collectKeys(bodies);
    for (const forbidden of FORBIDDEN_KEYS) expect(keys.has(forbidden), forbidden).toBe(false);
  });

  it("orders upcoming auctions soonest first and past auctions separately", async () => {
    const upcoming = await get<PageDto<AuctionSummaryDto>>("/auctions");
    expect(upcoming.items.every((a) => a.status !== "CLOSED")).toBe(true);
    const starts = upcoming.items.map((a) => a.startsAt);
    expect([...starts].sort()).toEqual(starts);
    const past = await get<PageDto<AuctionSummaryDto>>("/auctions?when=past&sort=starts_latest");
    expect(past.items.map((a) => a.slug)).toEqual(["prints-maps-autumn"]);
    expect(upcoming.items[0]!.coverImage?.url).toMatch(/^\/media\/u\/seed\/.+\.svg$/);
  });
});

describe.skipIf(hasTestDb)("public catalogue API (PostgreSQL) — SKIPPED", () => {
  it.skip("TEST_DATABASE_URL is not configured; integration tests did not run", () => undefined);
});
