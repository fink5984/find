import { type INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaService } from "../src/database/prisma.service.js";
import { ManageAuctionsService } from "../src/modules/manage/auctions.manage.service.js";
import { auctionInput, Client, collectKeys, createTestApp, FORBIDDEN_KEYS, hasTestDb, makeHouse, makeUser, setHousePublished, type TestUser } from "./helpers.js";

describe.skipIf(!hasTestDb)("auction creation, catalogue editing and publishing (PostgreSQL)", () => {
  let app: INestApplication;
  let house: { id: string; slug: string };
  let owner: TestUser;
  let base: string;
  const anon = () => new Client(app);

  beforeAll(async () => {
    app = await createTestApp();
    house = await makeHouse(app, "catalog", true);
    owner = await makeUser(app, { tag: "cat-owner", houseId: house.id, role: "OWNER" });
    base = `/api/v1/manage/houses/${house.slug}`;
  });
  afterAll(async () => {
    if (house) await setHousePublished(app, house.id, false);
    await app?.close();
  });

  const newAuction = async (overrides: Record<string, unknown> = {}) => {
    const res = await owner.client.post(`${base}/auctions`, auctionInput(overrides));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as { slug: string; id: string };
  };
  const addLot = async (slug: string, body: Record<string, unknown>) => owner.client.post(`${base}/auctions/${slug}/lots`, { startingPriceMinor: "100000", ...body });

  it("creates an auction with full settings and validates inputs", async () => {
    const a = await owner.client.post(`${base}/auctions`, auctionInput({
      auctionNumber: "112",
      subtitle: "Winter evening sale",
      format: "TIMED",
      endsAt: new Date(Date.now() + 12 * 86_400_000).toISOString(),
      previewStartsAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
      previewEndsAt: new Date(Date.now() + 6 * 86_400_000).toISOString(),
      location: "Tel Aviv",
      taxBase: "PREMIUM",
      shippingInfo: "Courier",
      collectionInfo: "By appointment",
      contactInfo: "+972-3-000-0000",
      registrationRequired: true,
      biddingRules: [{ fromMinor: "0", incrementMinor: "5000" }, { fromMinor: "100000", incrementMinor: "10000" }],
    }));
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ auctionNumber: "112", publicationStatus: "DRAFT", runState: "UPCOMING", buyerPremiumBps: 2000, taxRateBps: 1800, feeVersion: 1 });
    expect(a.body.biddingRules).toHaveLength(2);

    const bad = [
      auctionInput({ currency: "XYZ" }),
      auctionInput({ timezone: "Mars/Olympus" }),
      auctionInput({ format: "TIMED" }), // missing end
      auctionInput({ buyerPremiumBps: 10001 }),
      auctionInput({ buyerPremiumBps: 12.5 }),
      auctionInput({ biddingRules: [{ fromMinor: "100", incrementMinor: "5" }] }),
      auctionInput({ startsAt: "tomorrow" }),
    ];
    for (const body of bad) expect((await owner.client.post(`${base}/auctions`, body)).status, JSON.stringify(body)).toBe(400);
    expect((await owner.client.post(`${base}/auctions`, auctionInput({ auctionNumber: "112" }))).status).toBe(409);
  });

  it("versions fee changes and audits them", async () => {
    const a = await newAuction();
    const res = await owner.client.patch(`${base}/auctions/${a.slug}`, { buyerPremiumBps: 2500 });
    expect(res.body.feeVersion).toBe(2);
    const prisma = app.get(PrismaService).client;
    const ev = await prisma.auditEvent.findFirstOrThrow({ where: { action: "auction.fees_changed", targetId: a.id } });
    expect(ev.metadata).toMatchObject({ before: { buyerPremiumBps: 2000 }, after: { buyerPremiumBps: 2500 } });
  });

  it("edits a catalogue: lot numbers, duplicates, reorder, bulk, inline edits, concurrency", async () => {
    const a = await newAuction({ title: "Catalogue editing" });
    const l1 = await addLot(a.slug, { lotNumber: "1", title: "First", tags: ["glass", "glass", "1960s"] });
    expect(l1.status).toBe(201);
    expect(l1.body.tags).toEqual(["glass", "1960s"]);
    expect((await addLot(a.slug, { lotNumber: "1", title: "Dup" })).status).toBe(409);
    expect((await addLot(a.slug, { lotNumber: "1-a", title: "Bad" })).status).toBe(400);
    expect((await addLot(a.slug, { lotNumber: "2", title: "Bad range", estimateLowMinor: "500", estimateHighMinor: "100" })).status).toBe(400);
    expect((await addLot(a.slug, { lotNumber: "2", title: "Bad cat", categorySlug: "nope" })).status).toBe(400);
    const l2 = await addLot(a.slug, { lotNumber: "2", title: "Second", categorySlug: "art-design", reservePriceMinor: "250000", internalNotes: "Consignor wants 2.5k" });
    expect(l2.body.reservePrice).toEqual({ amountMinor: "250000", currency: "ILS" });

    const dup = await owner.client.post(`${base}/auctions/${a.slug}/lots/${l1.body.id}/duplicate`, {});
    expect(dup.status).toBe(201);
    expect(dup.body.lotNumber).toBe("1A");
    let list = await owner.client.get(`${base}/auctions/${a.slug}/lots`);
    expect(list.body.items.map((l: { lotNumber: string }) => l.lotNumber)).toEqual(["1", "1A", "2"]);

    const ids = list.body.items.map((l: { id: string }) => l.id).reverse();
    expect((await owner.client.put(`${base}/auctions/${a.slug}/lots/order`, { ids })).status).toBe(204);
    expect((await owner.client.put(`${base}/auctions/${a.slug}/lots/order`, { ids: ids.slice(1) })).status).toBe(400);
    list = await owner.client.get(`${base}/auctions/${a.slug}/lots`);
    expect(list.body.items.map((l: { lotNumber: string }) => l.lotNumber)).toEqual(["2", "1A", "1"]);

    // Inline edit of price + lot number, with optimistic concurrency.
    // Reordering touched the lot, so the client re-reads it before an inline edit.
    const fresh = (await owner.client.get(`${base}/auctions/${a.slug}/lots/${l1.body.id}`)).body;
    const edited = await owner.client.patch(`${base}/auctions/${a.slug}/lots/${l1.body.id}`, { startingPriceMinor: "150000", lotNumber: "3", expectedUpdatedAt: fresh.updatedAt });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ lotNumber: "3", startingPrice: { amountMinor: "150000" } });
    expect((await owner.client.patch(`${base}/auctions/${a.slug}/lots/${l1.body.id}`, { title: "Stale", expectedUpdatedAt: fresh.updatedAt })).status).toBe(409);
    expect((await owner.client.patch(`${base}/auctions/${a.slug}/lots/${l1.body.id}`, { lotNumber: "2" })).status).toBe(409);

    const bulk = await owner.client.post(`${base}/auctions/${a.slug}/lots/bulk`, { lotIds: ids, action: "set_category", categorySlug: "ceramics-glass" });
    expect(bulk.body.updated).toBe(3);
    const search = await owner.client.get(`${base}/auctions/${a.slug}/lots?q=glass`);
    expect(search.body.total).toBeGreaterThanOrEqual(1);
  });

  it("validates, publishes, protects published records and never leaks confidential fields", async () => {
    const a = await newAuction({ title: "Publishing flow" });
    const empty = await owner.client.get(`${base}/auctions/${a.slug}/publication-check`);
    expect(empty.body.canPublish).toBe(false);
    expect(empty.body.issues.map((i: { code: string }) => i.code)).toContain("NO_LOTS");
    expect((await owner.client.post(`${base}/auctions/${a.slug}/publish`, { confirm: true })).status).toBe(409);

    const lot = await addLot(a.slug, { lotNumber: "7", title: "Confidential test lot", reservePriceMinor: "999900", internalNotes: "SECRET-NOTE", externalRef: "ERP-77" });
    const draftOnly = await addLot(a.slug, { lotNumber: "8", title: "Will be withdrawn" });
    await owner.client.patch(`${base}/auctions/${a.slug}/lots/${draftOnly.body.id}`, { status: "WITHDRAWN" });

    // Drafts are invisible publicly.
    expect((await anon().get(`/api/v1/houses/${house.slug}/auctions/${a.slug}`)).status).toBe(404);

    // Private preview uses the public contract: no confidential fields.
    const preview = await owner.client.get(`${base}/auctions/${a.slug}/preview`);
    expect(preview.status).toBe(200);
    expect(preview.body.publicationStatus).toBe("DRAFT");
    expect(JSON.stringify(preview.body)).not.toMatch(/SECRET-NOTE|999900|ERP-77/);

    expect((await owner.client.post(`${base}/auctions/${a.slug}/publish`, { confirm: false })).status).toBe(400);
    const pub = await owner.client.post(`${base}/auctions/${a.slug}/publish`, { confirm: true });
    expect(pub.status).toBe(200);
    expect(pub.body).toMatchObject({ publicationStatus: "PUBLISHED", publishedLotCount: 1 });

    const publicAuction = await anon().get(`/api/v1/houses/${house.slug}/auctions/${a.slug}`);
    expect(publicAuction.status).toBe(200);
    expect(publicAuction.body).toMatchObject({ status: "PUBLISHED", buyerPremiumBps: 2000, terms: "Test terms." });
    const publicLot = await anon().get(`/api/v1/houses/${house.slug}/auctions/${a.slug}/lots/7`);
    expect(publicLot.status).toBe(200);
    expect((await anon().get(`/api/v1/houses/${house.slug}/auctions/${a.slug}/lots/8`)).status).toBe(404);
    const bodies = [publicAuction.body, publicLot.body, (await anon().get(`/api/v1/lots?house=${house.slug}&pageSize=60`)).body];
    const keys = collectKeys(bodies);
    for (const k of FORBIDDEN_KEYS) expect(keys.has(k), k).toBe(false);
    expect(JSON.stringify(bodies)).not.toMatch(/SECRET-NOTE|999900|ERP-77/);

    // Published records are protected.
    expect((await owner.client.delete(`${base}/auctions/${a.slug}/lots/${lot.body.id}`)).status).toBe(409);
    expect((await owner.client.patch(`${base}/auctions/${a.slug}/lots/${lot.body.id}`, { lotNumber: "77" })).status).toBe(409);
    expect((await owner.client.patch(`${base}/auctions/${a.slug}/lots/${lot.body.id}`, { publicationStatus: "DRAFT" })).status).toBe(409);
    expect((await owner.client.patch(`${base}/auctions/${a.slug}`, { format: "TIMED", endsAt: new Date(Date.now() + 20 * 86_400_000).toISOString() })).status).toBe(409);
    expect((await owner.client.delete(`${base}/auctions/${a.slug}`)).status).toBe(409);
    // Editing descriptive text and the reserve is allowed (and audited).
    expect((await owner.client.patch(`${base}/auctions/${a.slug}/lots/${lot.body.id}`, { description: "Updated", reservePriceMinor: "1" })).status).toBe(200);

    const history = await owner.client.get(`${base}/auctions/${a.slug}/publication-history`);
    expect(history.body[0]).toMatchObject({ fromStatus: "DRAFT", toStatus: "PUBLISHED", lotCount: 1 });

    // Cancel requires a reason, hides it publicly, then it can be archived.
    expect((await owner.client.post(`${base}/auctions/${a.slug}/cancel`, {})).status).toBe(400);
    expect((await owner.client.post(`${base}/auctions/${a.slug}/cancel`, { note: "Venue unavailable" })).status).toBe(200);
    expect((await anon().get(`/api/v1/houses/${house.slug}/auctions/${a.slug}`)).status).toBe(404);
    expect((await owner.client.post(`${base}/auctions/${a.slug}/publish`, { confirm: true })).status).toBe(409);
    expect((await owner.client.post(`${base}/auctions/${a.slug}/archive`, {})).status).toBe(200);
    expect((await owner.client.patch(`${base}/auctions/${a.slug}`, { title: "Too late" })).status).toBe(409);
  });

  it("schedules a publication and publishes it when due (idempotent job)", async () => {
    const a = await newAuction({ title: "Scheduled sale" });
    await addLot(a.slug, { lotNumber: "1", title: "Scheduled lot" });
    const when = new Date(Date.now() + 60 * 60_000).toISOString();
    const res = await owner.client.post(`${base}/auctions/${a.slug}/publish`, { confirm: true, publishAt: when });
    expect(res.body).toMatchObject({ publicationStatus: "SCHEDULED", publishAt: when });
    expect((await anon().get(`/api/v1/houses/${house.slug}/auctions/${a.slug}`)).status).toBe(404);

    const service = app.get(ManageAuctionsService);
    await service.publishDue(new Date());
    expect((await anon().get(`/api/v1/houses/${house.slug}/auctions/${a.slug}`)).status).toBe(404);
    const later = new Date(Date.now() + 2 * 60 * 60_000);
    await Promise.all([service.publishDue(later), service.publishDue(later)]); // concurrent runs
    expect((await anon().get(`/api/v1/houses/${house.slug}/auctions/${a.slug}`)).status).toBe(200);
    const history = await owner.client.get(`${base}/auctions/${a.slug}/publication-history`);
    expect(history.body.filter((h: { toStatus: string }) => h.toStatus === "PUBLISHED")).toHaveLength(1);
  });

  it("deletes only never-published draft auctions", async () => {
    const a = await newAuction({ title: "Throwaway" });
    await addLot(a.slug, { lotNumber: "1", title: "x" });
    expect((await owner.client.delete(`${base}/auctions/${a.slug}`)).status).toBe(204);
    expect((await owner.client.get(`${base}/auctions/${a.slug}`)).status).toBe(404);
  });

  it("dashboard reflects counts and outstanding tasks", async () => {
    const d = await owner.client.get(`${base}/dashboard`);
    expect(d.status).toBe(200);
    expect(d.body.role).toBe("OWNER");
    expect(d.body.counts.totalLots).toBeGreaterThan(0);
    expect(d.body.tasks.map((t: { code: string }) => t.code)).toEqual(expect.arrayContaining(["LOTS_WITHOUT_IMAGES"]));
    expect(d.body.recentActivity.length).toBeGreaterThan(0);
  });
});
