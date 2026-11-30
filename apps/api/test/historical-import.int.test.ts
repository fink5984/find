/**
 * Phase 02.5 — historical import pipeline against the real (test) PostgreSQL database and local
 * object storage. The source is an in-memory FICTIONAL feed in the provider's document shape;
 * no network access and no real auction data are used.
 */
import { type INestApplication } from "@nestjs/common";
import sharp from "sharp";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaService } from "../src/database/prisma.service.js";
import type { ImportTargets, TargetHouse } from "../src/modules/historical-import/config.js";
import { DEFAULT_TUNING } from "../src/modules/historical-import/config.js";
import { buildReport, demoCleanup, demoCleanupPreview, rollbackBatch } from "../src/modules/historical-import/maintenance.js";
import { HistoricalImportRunner } from "../src/modules/historical-import/runner.js";
import { SafeHttpError } from "../src/modules/historical-import/safe-http.js";
import type { CatalogFetch, SourceAdapter, SourceHouseListing } from "../src/modules/historical-import/types.js";
import { STORAGE, type StorageDriver } from "../src/modules/media/storage.js";
import { createTestApp, hasTestDb, makeUser, RUN, uniqueSlug } from "./helpers.js";

const CODE = `hx${RUN}`.toLowerCase().replace(/[^a-z0-9]/g, "");
const BLOCKED_CODE = `${CODE}b`;
const IMG = "https://img.fixture.test";

const lot = (id: number, lotNumber: string, extra: Record<string, unknown> = {}) => ({ id, lotNumber, startPrice: 100, sold: false, images: [], description: { he: `תיאור פריט ${lotNumber}` }, ...extra });

function catalogs(): Record<string, Record<string, unknown>> {
  return {
    "800001": {
      catalog: { key: 800001, number: "5", date: "2024-03-05", time: "20:00", state: "ENDED", currency: "USD", buyersPremiumPercent: 25, lotsCount: 6, name: { he: "מכירה בדיונית 5", en: "Fictional sale 5" }, url: "https://feed.fixture.test/c/800001" },
      lots: [
        lot(1, "1", { title: { he: "פריט ראשון", en: "First item" }, sold: true, soldPrice: 1600, startPrice: 500, estimateMin: 700, estimateMax: 900, images: [`${IMG}/1a.jpg`, `${IMG}/1b.jpg`], category: { he: "ספרי חסידות", en: "Hassidic Sefarim" } }),
        lot(2, "2A", { images: [`${IMG}/2.jpg`] }),
        lot(3, "3", { removedFromAuction: true }),
        lot(4, "4", { sold: true, soldPrice: 250, images: [`${IMG}/dup-a.jpg`] }),
        lot(5, "5", { sold: true, soldPrice: 99.5, images: [`${IMG}/dup-b.jpg`, `${IMG}/broken.jpg`] }),
        lot(6, "A", { images: [`${IMG}/6.jpg`] }),
      ],
    },
    "800002": { catalog: { key: 800002, number: "6", part: "1", date: "2024-06-01", time: "19:00", state: "ENDED", currency: "USD", lotsCount: 2 }, lots: [lot(21, "1", { images: [`${IMG}/21.jpg`] }), lot(22, "2")] },
    "800003": { catalog: { key: 800003, number: "6", part: "2", date: "2024-06-02", time: "19:00", state: "ENDED", currency: "USD", lotsCount: 2 }, lots: [lot(31, "1"), lot(32, "2", { sold: true, soldPrice: 10 })] },
    "800004": { catalog: { key: 800004, number: "7", date: "2099-01-01", time: "19:00", state: "READY", currency: "USD", lotsCount: 1 }, lots: [lot(41, "1")] },
  };
}

class FixtureAdapter implements SourceAdapter {
  readonly provider = "test-feed";
  readonly retrievalMethod = "in-memory fixture";
  readonly imageHosts = ["img.fixture.test"] as const;
  docs = catalogs();
  fetches: string[] = [];
  /** Called after each catalogue fetch (used to simulate an interruption). */
  afterFetch: (key: string) => void = () => undefined;

  async listHouse(code: string): Promise<SourceHouseListing> {
    return {
      house: { code, name: { he: "בית בדיוני", en: "Fictional House" }, address: { he: "רחוב בדיוני 1" }, country: "IL", region: "IL", url: `https://feed.fixture.test/h/${code}` },
      catalogs: Object.entries(this.docs).map(([key, d]) => {
        const c = d.catalog as Record<string, unknown>;
        return { key, number: c.number as string, date: c.date as string, time: c.time as string, name: {}, state: c.state as string, type: "auction", lotsCount: c.lotsCount as number, soldLots: null, currency: "USD", url: null };
      }),
    };
  }

  async fetchCatalog(_code: string, key: string): Promise<CatalogFetch> {
    this.fetches.push(key);
    const doc = structuredClone(this.docs[key]);
    this.afterFetch(key);
    return { notModified: false, etag: `"${key}"`, document: doc };
  }
}

const imageCache = new Map<string, Buffer>();
let brokenEnabled = true;
let downloads = 0;
async function fetchImage(url: string): Promise<Buffer> {
  downloads++;
  if (!url.startsWith(`${IMG}/`)) throw new SafeHttpError("URL_HOST_NOT_ALLOWED", "not approved");
  if (url.endsWith("broken.jpg") && brokenEnabled) throw new SafeHttpError("HTTP_503", "temporarily unavailable", { status: 503 });
  const key = url.includes("dup-") ? "dup" : url;
  if (!imageCache.has(key)) {
    const seed = [...key].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 255, 7);
    imageCache.set(key, await sharp({ create: { width: 120, height: 90, channels: 3, background: { r: seed, g: 255 - seed, b: (seed * 3) % 255 } } }).jpeg().toBuffer());
  }
  return imageCache.get(key)!;
}

const target = (code: string, slug: string, authorized: boolean): TargetHouse => ({
  code,
  slug,
  displayName: { he: "בית בדיוני" },
  timezone: "Asia/Jerusalem",
  websiteUrl: null,
  discoveryUrls: [],
  rights: authorized ? { status: "AUTHORIZED", reference: "Fixture authorization (tests)", allowText: true, allowImages: true, allowPublish: true } : { status: "UNVERIFIED", reference: null, allowText: false, allowImages: false, allowPublish: false },
});

describe.skipIf(!hasTestDb)("historical import (PostgreSQL + local storage)", () => {
  let app: INestApplication;
  let prisma: PrismaService["client"];
  let storage: StorageDriver;
  let adapter: FixtureAdapter;
  let targets: ImportTargets;
  const slug = uniqueSlug("hist");
  const blockedSlug = uniqueSlug("histb");
  const batches: string[] = [];
  const runner = (overrides: Partial<ConstructorParameters<typeof HistoricalImportRunner>[0]> = {}) =>
    new HistoricalImportRunner({ prisma, storage, adapter, targets, tuning: { ...DEFAULT_TUNING, lotBatchSize: 2, minRequestIntervalMs: 0 }, outDir: "../../.local/test-historical-import", log: () => undefined, fetchImage, ...overrides });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService).client;
    storage = app.get<StorageDriver>(STORAGE);
    adapter = new FixtureAdapter();
    targets = { provider: "test-feed", houses: [target(CODE, slug, true), target(BLOCKED_CODE, blockedSlug, false)] };
  });

  afterAll(async () => {
    // Remove everything this file imported (also exercises rollback across batches).
    for (const b of [...batches].reverse()) await rollbackBatch(prisma, storage, b, true, "../../.local/test-historical-import");
    // Anything re-attributed between batches: remove by source provider so later files see no test data.
    const houseIds = (await prisma.auctionHouse.findMany({ where: { sourceProvider: "test-feed" }, select: { id: true } })).map((h) => h.id);
    await prisma.lot.deleteMany({ where: { houseId: { in: houseIds } } });
    await prisma.auction.deleteMany({ where: { houseId: { in: houseIds } } });
    await prisma.mediaAsset.deleteMany({ where: { houseId: { in: houseIds } } });
    await prisma.houseMembership.deleteMany({ where: { houseId: { in: houseIds } } });
    await prisma.auctionHouse.deleteMany({ where: { id: { in: houseIds } } });
    await app?.close();
  });

  const house = () => prisma.auctionHouse.findUniqueOrThrow({ where: { slug } });
  const auctionByKey = (key: string) => prisma.auction.findUniqueOrThrow({ where: { sourceProvider_sourceHouseId_sourceAuctionId: { sourceProvider: "test-feed", sourceHouseId: CODE, sourceAuctionId: key } } });
  const lotByKey = (auctionKey: string, lotKey: string) =>
    prisma.lot.findUniqueOrThrow({ where: { sourceProvider_sourceHouseId_sourceAuctionId_sourceLotId: { sourceProvider: "test-feed", sourceHouseId: CODE, sourceAuctionId: auctionKey, sourceLotId: lotKey } }, include: { images: { orderBy: { position: "asc" } }, category: true } });

  it("imports an authorized house into the existing entities with results, provenance and images", async () => {
    const r = await runner().import([CODE]);
    batches.push(r.batchId);
    expect(r.status).toBe("COMPLETED_WITH_ERRORS"); // one image is temporarily unavailable
    expect(r.counters).toMatchObject({ auctionsImported: 3, imagesFailed: 1 });

    const h = await house();
    expect(h).toMatchObject({ isExternalHistorical: true, sourceProvider: "test-feed", sourceHouseId: CODE, rightsStatus: "AUTHORIZED", publicationStatus: "PUBLISHED", name: "בית בדיוני", countryCode: "IL" });
    expect(await prisma.houseMembership.count({ where: { houseId: h.id } })).toBe(0); // no fictional staff accounts

    const a = await auctionByKey("800001");
    expect(a).toMatchObject({ runState: "CLOSED", publicationStatus: "PUBLISHED", auctionNumber: "5", currency: "USD", buyerPremiumBps: 2500, isExternalHistorical: true, registrationRequired: false, title: "מכירה בדיונית 5" });
    expect(a.startsAt.toISOString()).toBe("2024-03-05T18:00:00.000Z"); // original date, not the import date

    const l1 = await lotByKey("800001", "1");
    expect(l1).toMatchObject({ lotNumber: "1", status: "SOLD", resultStatus: "SOLD", soldPriceMinor: 160000n, soldPriceBasis: "UNSPECIFIED", startingPriceMinor: 50000n, estimateLowMinor: 70000n, estimateHighMinor: 90000n, title: "פריט ראשון" });
    expect(l1.category?.slug).toBe("books-manuscripts");
    expect((l1.sourceContent as { texts: { title: Record<string, string> } }).texts.title).toEqual({ he: "פריט ראשון", en: "First item" });
    expect(l1.images).toHaveLength(2);
    expect(l1.images.map((i) => i.position)).toEqual([0, 1]);
    const assets = await prisma.mediaAsset.findMany({ where: { id: { in: l1.images.map((i) => i.assetId!) } } });
    expect(assets.map((x) => x.sourceUrl).sort()).toEqual([`${IMG}/1a.jpg`, `${IMG}/1b.jpg`]);
    expect(assets.every((x) => x.status === "READY" && /^[0-9a-f]{64}$/.test(x.sha256 ?? "") && x.originalKey.startsWith("originals/"))).toBe(true);
    expect(await storage.size(assets[0]!.originalKey, "private")).toBeGreaterThan(0);
    expect(l1.images[0]!.storageKey).toMatch(/^u\/.+\/display\.webp$/);

    expect((await lotByKey("800001", "2")).lotNumber).toBe("2A");
    expect((await lotByKey("800001", "2")).resultStatus).toBe("UNSOLD");
    expect((await lotByKey("800001", "3")).resultStatus).toBe("WITHDRAWN");
    expect((await lotByKey("800001", "5")).soldPriceMinor).toBe(9950n); // exact decimal
    // "A" cannot be a FIND lot number: reported, not renumbered or invented.
    expect(await prisma.lot.count({ where: { sourceHouseId: CODE, sourceLotId: "6" } })).toBe(0);
    expect(await prisma.historicalImportIssue.count({ where: { batchId: r.batchId, code: "LOT_NUMBER_UNSUPPORTED" } })).toBe(1);
    // Upcoming catalogue never imported.
    expect(await prisma.auction.count({ where: { sourceHouseId: CODE, sourceAuctionId: "800004" } })).toBe(0);
  });

  it("keeps separate sessions (Part 1 / Part 2) as separate auctions", async () => {
    const [p1, p2] = await Promise.all([auctionByKey("800002"), auctionByKey("800003")]);
    expect(p1.auctionNumber).toBe("6-1");
    expect(p2.auctionNumber).toBe("6-2");
    expect(p1.id).not.toBe(p2.id);
  });

  it("stores byte-identical images once and reuses the asset", async () => {
    const [l4, l5] = await Promise.all([lotByKey("800001", "4"), lotByKey("800001", "5")]);
    expect(l4.images[0]!.assetId).toBe(l5.images[0]!.assetId);
    const h = await house();
    const shaCounts = await prisma.mediaAsset.groupBy({ by: ["sha256"], where: { houseId: h.id, status: "READY" }, _count: { _all: true } });
    expect(shaCounts.every((g) => g._count._all === 1)).toBe(true);
  });

  it("is served by the existing marketplace API as a closed auction", async () => {
    const a = await auctionByKey("800001");
    const past = await request(app.getHttpServer()).get(`/api/v1/auctions?house=${slug}&when=past&pageSize=10`);
    expect(past.status).toBe(200);
    expect(past.body.items.map((x: { slug: string }) => x.slug)).toContain(a.slug);
    const detail = await request(app.getHttpServer()).get(`/api/v1/houses/${slug}/auctions/${a.slug}/lots/1`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ lotNumber: "1", status: "SOLD", title: "פריט ראשון" });
    expect(detail.body.images[0].url).toMatch(/^\/media\/u\//);
    // The published sold price of a SOLD historical lot is public by design (Tiferet follow-up);
    // provenance fields and source URLs never are.
    expect(detail.body.soldPrice).toEqual({ amountMinor: "160000", currency: "USD" });
    expect(JSON.stringify(detail.body)).not.toMatch(/sourceContent|rightsStatus|img\.fixture\.test|soldPriceBasis/);
  });

  it("re-running is idempotent: no duplicate houses, auctions, lots, images or categories", async () => {
    const before = { houses: await prisma.auctionHouse.count(), auctions: await prisma.auction.count(), lots: await prisma.lot.count(), images: await prisma.lotImage.count(), assets: await prisma.mediaAsset.count(), categories: await prisma.category.count() };
    downloads = 0;
    const r = await runner().import([CODE]);
    batches.push(r.batchId);
    const after = { houses: await prisma.auctionHouse.count(), auctions: await prisma.auction.count(), lots: await prisma.lot.count(), images: await prisma.lotImage.count(), assets: await prisma.mediaAsset.count(), categories: await prisma.category.count() };
    expect(after).toEqual(before);
    expect(r.counters.duplicatesPrevented).toBeGreaterThan(0);
    expect(r.counters.imagesImported).toBe(0);
    // Fully synchronized lots are skipped; only lot 5 (whose second image failed) is re-attempted:
    // its broken image, plus its first image if that URL lost the identical-bytes race to lot 4
    // (a URL de-duplicated by content hash keeps no row of its own).
    expect(downloads).toBeGreaterThanOrEqual(1);
    expect(downloads).toBeLessThanOrEqual(2);
  });

  it("updates only records whose source data changed", async () => {
    const lot4Before = await lotByKey("800001", "4");
    (adapter.docs["800001"]!.lots as Record<string, unknown>[])[0]!.description = { he: "תיאור מעודכן במקור" };
    const r = await runner().import([CODE], { auctionKey: "800001" });
    batches.push(r.batchId);
    expect((await lotByKey("800001", "1")).description).toBe("תיאור מעודכן במקור");
    const lot4After = await lotByKey("800001", "4");
    expect(lot4After.updatedAt.getTime() >= lot4Before.updatedAt.getTime()).toBe(true);
    expect(lot4After.sourceDataHash).toBe(lot4Before.sourceDataHash);
  });

  it("isolates a failed image and recovers it with retry-images", async () => {
    const firstBatch = batches[0]!;
    const before = await lotByKey("800001", "5");
    expect(before.images).toHaveLength(1);
    expect(await prisma.historicalImportIssue.count({ where: { batchId: firstBatch, kind: "IMAGE", resolvedAt: null } })).toBe(1);
    brokenEnabled = false;
    const r = await runner().retryImages(firstBatch);
    expect(r.stats.imported).toBe(1);
    const after = await lotByKey("800001", "5");
    expect(after.images).toHaveLength(2);
    expect(after.images[0]!.assetId).toBe(before.images[0]!.assetId); // order preserved: primary unchanged
    expect(await prisma.historicalImportIssue.count({ where: { batchId: firstBatch, kind: "IMAGE", resolvedAt: null } })).toBe(0);
  });

  it("never opens a historical auction or accepts registrations", async () => {
    const a = await auctionByKey("800001");
    await expect(prisma.auction.update({ where: { id: a.id }, data: { runState: "OPEN" } })).rejects.toThrow();
    const buyer = await makeUser(app, { tag: "histbuyer" });
    const res = await buyer.client.post(`/api/v1/me/registrations`, { houseSlug: slug, auctionSlug: a.slug });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: "CONFLICT", message: "REGISTRATION_NOT_REQUIRED" });
    // Even if registration were switched on, the CLOSED run state refuses it.
    await prisma.auction.update({ where: { id: a.id }, data: { registrationRequired: true } });
    try {
      const again = await buyer.client.post(`/api/v1/me/registrations`, { houseSlug: slug, auctionSlug: a.slug });
      expect(again.status).toBe(409);
      expect(again.body.error.message).toBe("AUCTION_CLOSED");
    } finally {
      await prisma.auction.update({ where: { id: a.id }, data: { registrationRequired: false } });
    }
    expect(await prisma.bidderRegistration.count({ where: { auctionId: a.id } })).toBe(0);
  });

  it("hides imported content without recorded authorization and blocks its publication", async () => {
    const h = await house();
    const a = await auctionByKey("800001");
    await prisma.auctionHouse.update({ where: { id: h.id }, data: { rightsStatus: "UNVERIFIED" } });
    try {
      expect((await request(app.getHttpServer()).get(`/api/v1/houses/${slug}/auctions/${a.slug}`)).status).toBe(404);
      expect((await request(app.getHttpServer()).get(`/api/v1/houses/${slug}`)).status).toBe(404);
      const owner = await makeUser(app, { tag: "histowner", houseId: h.id, role: "OWNER" });
      const check = await owner.client.get(`/api/v1/manage/houses/${slug}/auctions/${a.slug}/publication-check`);
      expect(check.status).toBe(200);
      expect(check.body.issues.map((i: { code: string }) => i.code)).toContain("RIGHTS_NOT_AUTHORIZED");
    } finally {
      await prisma.auctionHouse.update({ where: { id: h.id }, data: { rightsStatus: "AUTHORIZED" } });
      await prisma.houseMembership.deleteMany({ where: { houseId: h.id } });
    }
  });

  it("does not persist anything for a house without authorization", async () => {
    const r = await runner().import([BLOCKED_CODE]);
    expect(r.status).toBe("BLOCKED");
    expect(r.blockers.join(" ")).toMatch(/UNVERIFIED/);
    expect(await prisma.auctionHouse.count({ where: { sourceHouseId: BLOCKED_CODE } })).toBe(0);
    const job = await prisma.historicalImportJob.findUniqueOrThrow({ where: { id: r.jobId } });
    expect(job.rightsBlockers).toBeTruthy();
  });

  it("resumes an interrupted import from its checkpoint", async () => {
    // Fresh house code so the whole archive is imported again from scratch.
    const code = `${CODE}r`;
    const resumeSlug = uniqueSlug("histr");
    targets.houses.push(target(code, resumeSlug, true));
    brokenEnabled = false;
    const interrupted = runner({ tuning: { ...DEFAULT_TUNING, catalogConcurrency: 1, lotBatchSize: 2, minRequestIntervalMs: 0 } });
    adapter.afterFetch = (key) => {
      if (key === "800002") interrupted.stop();
    };
    const first = await interrupted.import([code]);
    batches.push(first.batchId);
    expect(first.status).toBe("INTERRUPTED");
    adapter.afterFetch = () => undefined;
    const doneFirst = await prisma.auction.count({ where: { sourceHouseId: code } });
    expect(doneFirst).toBeGreaterThanOrEqual(1);

    adapter.fetches = [];
    const resumed = await runner().import([code], { batchId: first.batchId });
    expect(resumed.status).toBe("COMPLETED");
    expect(adapter.fetches).not.toContain("800001"); // checkpointed auction skipped
    expect(await prisma.auction.count({ where: { sourceHouseId: code } })).toBe(3);
    expect(await prisma.lot.count({ where: { sourceHouseId: code } })).toBe(9);
  });

  it("reports measured numbers per house", async () => {
    const report = await buildReport(prisma, null);
    const mine = report.houses.find((h) => h.house === CODE)!;
    expect(mine).toMatchObject({ auctionsImported: 3, lotsImported: 9, sold: 4, unsold: 4, withdrawn: 1 });
    expect(mine.earliestAuction).toBe("2024-03-05T18:00:00.000Z");
    expect(mine.imageAssetsStored).toBeGreaterThan(0);
  });

  it("rolls back a batch completely", async () => {
    const code = `${CODE}r`;
    const batchId = batches.at(-1)!;
    const preview = await rollbackBatch(prisma, storage, batchId, false, "../../.local/test-historical-import");
    expect(preview.executed).toBe(false);
    expect(preview.preview.lots).toBe(9);
    const done = await rollbackBatch(prisma, storage, batchId, true, "../../.local/test-historical-import");
    expect(done.executed).toBe(true);
    expect(await prisma.lot.count({ where: { sourceHouseId: code } })).toBe(0);
    expect(await prisma.auction.count({ where: { sourceHouseId: code } })).toBe(0);
    expect(await prisma.auctionHouse.count({ where: { sourceHouseId: code } })).toBe(0);
  });

  it("demo cleanup identifies seed records and refuses without authorized replacement data", async () => {
    // Make the only authorized historical house non-public: no usable replacement dataset.
    const h = await house();
    await prisma.auctionHouse.update({ where: { id: h.id }, data: { publicationStatus: "DRAFT" } });
    try {
      const preview = await demoCleanupPreview(prisma);
      expect(preview.houses).toEqual(expect.arrayContaining(["beit-arava", "shaked-rare-books"]));
      expect(preview.counts.lots).toBeGreaterThan(0);
      const seedLots = await prisma.lot.count();
      const res = await demoCleanup(prisma, storage, { confirm: true, nodeEnv: "test", outDir: "../../.local/test-historical-import", includeUserContent: false });
      expect(res.executed).toBe(false);
      expect(res.blockers.join(" ")).toMatch(/No authorized, published real auction data/);
      expect(await prisma.lot.count()).toBe(seedLots);
      const prod = await demoCleanup(prisma, storage, { confirm: true, nodeEnv: "production", outDir: "../../.local/test-historical-import", includeUserContent: true });
      expect(prod.blockers.join(" ")).toMatch(/production/);
    } finally {
      await prisma.auctionHouse.update({ where: { id: h.id }, data: { publicationStatus: "PUBLISHED" } });
    }
  });
});
