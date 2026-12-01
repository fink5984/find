import { type INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaService } from "../src/database/prisma.service.js";
import { auctionInput, createTestApp, hasTestDb, makeHouse, makeUser, setHousePublished, type TestUser } from "./helpers.js";

/**
 * Phase 04.7 — sale duplication and CSV exports against PostgreSQL: house isolation,
 * permissions, what is (and is never) copied, exact money in exports, formula-injection safety.
 */
describe.skipIf(!hasTestDb)("Phase 04.7: sale duplication and CSV exports (PostgreSQL)", () => {
  let app: INestApplication;
  let house: { id: string; slug: string };
  let other: { id: string; slug: string };
  let owner: TestUser;
  let auctioneer: TestUser;
  let outsider: TestUser;
  let base: string;
  let source: { id: string; slug: string };

  beforeAll(async () => {
    app = await createTestApp();
    house = await makeHouse(app, "p047", true);
    other = await makeHouse(app, "p047-other", true);
    owner = await makeUser(app, { tag: "p047-owner", houseId: house.id, role: "OWNER" });
    auctioneer = await makeUser(app, { tag: "p047-auctioneer", houseId: house.id, role: "AUCTIONEER" });
    outsider = await makeUser(app, { tag: "p047-outsider", houseId: other.id, role: "OWNER" });
    base = `/api/v1/manage/houses/${house.slug}`;

    const a = await owner.client.post(
      `${base}/auctions`,
      auctionInput({ title: "Spring sale of books", subtitle: "Evening session", terms: "House terms", buyerPremiumBps: 2200, biddingRules: [{ fromMinor: "0", incrementMinor: "5000" }] }),
    );
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    source = a.body;
    for (const [n, title] of [
      ["1", "First edition, 1850"],
      ["2", '=HYPERLINK("http://x","click")'],
      ["3", "Letter, signed"],
    ] as const) {
      const r = await owner.client.post(`${base}/auctions/${source.slug}/lots`, { lotNumber: n, title, startingPriceMinor: "123456", estimateLowMinor: "200000", estimateHighMinor: "300000", reservePriceMinor: "150000" });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    }
    // A recorded outcome on the source must never travel to the copy.
    const prisma = app.get(PrismaService).client;
    await prisma.lot.updateMany({ where: { auctionId: source.id, lotNumber: "3" }, data: { status: "UNSOLD" } });
  });

  afterAll(async () => {
    if (house) await setHousePublished(app, house.id, false);
    if (other) await setHousePublished(app, other.id, false);
    await app?.close();
  });

  const startsAt = () => new Date(Date.now() + 30 * 86_400_000).toISOString();

  it("duplicates a sale as a DRAFT with the chosen parts only", async () => {
    const res = await owner.client.post(`${base}/auctions/${source.slug}/duplicate`, { title: "Autumn sale of books", startsAt: startsAt(), copy: { details: true, terms: true, fees: true, lots: true } });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ title: "Autumn sale of books", subtitle: "Evening session", terms: "House terms", buyerPremiumBps: 2200, publicationStatus: "DRAFT", runState: "UPCOMING" });
    expect(res.body.slug).not.toBe(source.slug);
    expect(res.body.biddingRules).toHaveLength(1);

    const lots = await owner.client.get(`${base}/auctions/${res.body.slug}/lots`);
    expect(lots.body.items.map((l: { lotNumber: string }) => l.lotNumber)).toEqual(["1", "2", "3"]);
    for (const l of lots.body.items) {
      expect(l.publicationStatus).toBe("DRAFT");
      expect(l.status).toBe("QUEUED");
      expect(l.startingPrice).toEqual({ amountMinor: "123456", currency: "ILS" });
    }

    const prisma = app.get(PrismaService).client;
    const copy = await prisma.auction.findUniqueOrThrow({ where: { id: res.body.id }, select: { _count: { select: { awards: true } } } });
    expect(copy._count.awards).toBe(0);
    expect(await prisma.bidderRegistration.count({ where: { auctionId: res.body.id } })).toBe(0);
    const audit = await prisma.auditEvent.findFirstOrThrow({ where: { action: "auction.duplicated", targetId: res.body.id } });
    expect(audit.metadata).toMatchObject({ from: source.slug, lots: 3 });
  });

  it("copies nothing that was not chosen, and validates the request", async () => {
    const bare = await owner.client.post(`${base}/auctions/${source.slug}/duplicate`, { title: "Bare copy", startsAt: startsAt(), copy: {} });
    expect(bare.status).toBe(201);
    expect(bare.body.subtitle).toBeNull();
    expect(bare.body.biddingRules).toEqual([]);
    expect((await owner.client.get(`${base}/auctions/${bare.body.slug}/lots`)).body.total).toBe(0);

    expect((await owner.client.post(`${base}/auctions/${source.slug}/duplicate`, { title: "Bad", startsAt: startsAt(), copy: { images: true } })).status).toBe(400);
    expect((await owner.client.post(`${base}/auctions/${source.slug}/duplicate`, { title: "Bad", startsAt: "soon", copy: {} })).status).toBe(400);
    expect((await owner.client.post(`${base}/auctions/${source.slug}/duplicate`, { title: "X", startsAt: startsAt(), copy: {} })).status).toBe(400);
  });

  it("enforces permissions and house isolation for duplication", async () => {
    expect((await auctioneer.client.post(`${base}/auctions/${source.slug}/duplicate`, { title: "Not allowed", startsAt: startsAt(), copy: {} })).status).toBe(403);
    // Non-members get 404: the house's management area is not revealed to them.
    expect((await outsider.client.post(`${base}/auctions/${source.slug}/duplicate`, { title: "Not allowed", startsAt: startsAt(), copy: {} })).status).toBe(404);
    expect((await outsider.client.post(`/api/v1/manage/houses/${other.slug}/auctions/${source.slug}/duplicate`, { title: "Other house", startsAt: startsAt(), copy: {} })).status).toBe(404);
  });

  it("exports the catalogue as CSV with exact money and neutralised formulas", async () => {
    const res = await auctioneer.client.get(`${base}/exports/auctions/${source.slug}/catalogue.csv`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["content-disposition"]).toContain(`catalogue-${source.slug}.csv`);
    const text: string = res.text;
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const lines = text.slice(1).trim().split("\r\n");
    expect(lines[0]).toBe("lot_number,title,category,publication,lot_status,currency,opening_price,estimate_low,estimate_high,result,price,price_source,images");
    expect(lines).toHaveLength(4);
    expect(lines[1]).toContain("1234.56");
    expect(lines[1]).toContain("2000.00");
    // Confidential reserve prices are never exported.
    expect(text).not.toContain("1500.00");
    // A title starting with "=" is quoted as text, never a live formula.
    expect(lines[2]).toContain(`"'=HYPERLINK(""http://x"",""click"")"`);
    expect(lines[3]).toMatch(/,UNSOLD,/);
  });

  it("exports results and registrations only for the house's own staff", async () => {
    const results = await owner.client.get(`${base}/exports/results.csv`);
    expect(results.status).toBe(200);
    expect(results.text.slice(1).split("\r\n")[0]).toBe("auction_slug,auction_title,lot_number,lot_title,currency,hammer_price,award_status,closed_at_utc");
    const regs = await owner.client.get(`${base}/exports/registrations.csv?auction=${source.slug}`);
    expect(regs.status).toBe(200);
    expect((await outsider.client.get(`${base}/exports/results.csv`)).status).toBe(404);
    expect((await outsider.client.get(`${base}/exports/auctions/${source.slug}/catalogue.csv`)).status).toBe(404);
    expect((await owner.client.get(`/api/v1/manage/houses/${other.slug}/exports/results.csv`)).status).toBe(404);
    expect((await owner.client.get(`${base}/exports/auctions/no-such-sale/catalogue.csv`)).status).toBe(404);
  });
});
