/**
 * Phase 04.6 — buyer account, notifications, inquiries, public result/phase DTOs and the broadcast
 * administration endpoint, against the dedicated PostgreSQL test database.
 */
import { type INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaService } from "../src/database/prisma.service.js";
import { NotificationProjector } from "../src/modules/account/notification-projector.js";
import { NotificationsService } from "../src/modules/account/notifications.service.js";
import { uuidv7 } from "../src/modules/auction-engine/infrastructure/ids.js";
import { type EngineFixture, key, makeAuction } from "./engine-helpers.js";
import { createTestApp, hasTestDb, makeHouse, makeUser, setHousePublished, type TestUser } from "./helpers.js";

describe.skipIf(!hasTestDb)("Phase 04.6 buyer account and notifications (PostgreSQL)", () => {
  let app: INestApplication;
  let prisma: PrismaService["client"];
  let projector: NotificationProjector;
  let house: { id: string; slug: string };
  let otherHouse: { id: string; slug: string };
  let owner: TestUser;
  let outsiderStaff: TestUser;
  let admin: TestUser;
  let A: TestUser;
  let B: TestUser;
  let fx: EngineFixture;
  let hist: EngineFixture;

  const pub = (path: string, f: EngineFixture = fx) => `/api/v1/houses/${house.slug}/auctions/${f.auctionSlug}${path}`;
  const mng = (path: string) => `/api/v1/manage/houses/${house.slug}/auctions/${fx.auctionSlug}${path}`;
  const ref = (lotNumber: string, f: EngineFixture = fx) => ({ houseSlug: house.slug, auctionSlug: f.auctionSlug, lotNumber });
  const notes = async (u: TestUser, type?: string) => (await prisma.notification.findMany({ where: { userId: u.id, ...(type ? { type } : {}) }, orderBy: { createdAt: "asc" } }));

  beforeAll(async () => {
    app = await createTestApp({ ENGINE_OUTBOX_ENABLED: "false", ENGINE_REALTIME_ENABLED: "false" });
    prisma = app.get(PrismaService).client;
    projector = app.get(NotificationProjector);
    house = await makeHouse(app, "acct", true);
    otherHouse = await makeHouse(app, "acct-other");
    owner = await makeUser(app, { tag: "acct-owner", houseId: house.id, role: "OWNER" });
    outsiderStaff = await makeUser(app, { tag: "acct-outsider", houseId: otherHouse.id, role: "OWNER" });
    admin = await makeUser(app, { tag: "acct-admin", superAdmin: true });
    A = await makeUser(app, { tag: "acct-a" });
    B = await makeUser(app, { tag: "acct-b" });
    fx = await makeAuction(app, { houseId: house.id, houseSlug: house.slug, format: "LIVE", lotCount: 6 });
    hist = await makeAuction(app, { houseId: house.id, houseSlug: house.slug, historical: true, lotCount: 4 });
    // Historical results: 1 sold with price (fixture), 2 unsold, 3 sold without a published price, 4 unknown.
    await prisma.lot.update({ where: { id: hist.lots[1]!.id }, data: { status: "UNSOLD", resultStatus: "UNSOLD", soldPriceMinor: null, soldPriceBasis: null } });
    await prisma.lot.update({ where: { id: hist.lots[2]!.id }, data: { soldPriceMinor: null, soldPriceBasis: null } });
    await prisma.lot.update({ where: { id: hist.lots[3]!.id }, data: { status: "QUEUED", resultStatus: "RESULT_UNKNOWN", soldPriceMinor: null, soldPriceBasis: null } });
    for (const u of [A, B]) await prisma.bidderRegistration.create({ data: { houseId: house.id, auctionId: fx.auctionId, userId: u.id, status: "APPROVED" } });
    // Initialise the notification cursors before the events under test (history is never replayed).
    await projector.runOnce();
  });

  afterAll(async () => {
    if (house) await setHousePublished(app, house.id, false);
    await app?.close();
  });

  /* ------------------------- public result and phase ------------------------- */

  it("historical catalogue: explicit results, never the opening price as a result; phase HISTORICAL", async () => {
    const res = await A.client.get(pub("/lots?pageSize=10", hist));
    expect(res.status).toBe(200);
    const by = Object.fromEntries(res.body.items.map((l: { lotNumber: string }) => [l.lotNumber, l]));
    expect(by["1"].result).toEqual({ state: "SOLD", price: { amountMinor: "150000", currency: "ILS" }, priceBasis: "HAMMER" });
    expect(by["2"].result).toEqual({ state: "UNSOLD", price: null, priceBasis: null });
    expect(by["3"].result).toEqual({ state: "SOLD", price: null, priceBasis: null });
    expect(by["4"].result).toEqual({ state: "UNKNOWN", price: null, priceBasis: null });
    expect(by["2"].soldPrice).toBeNull();
    expect(by["1"].auction.phase).toBe("HISTORICAL");
    expect(by["1"].currentBid).toBeNull();
    const detail = (await A.client.get(`/api/v1/houses/${house.slug}/auctions/${hist.auctionSlug}`)).body;
    expect(detail).toMatchObject({ phase: "HISTORICAL", isHistorical: true, registrationOpen: false });
  });

  it("catalogue filters: result, price range on final price, sold-price sort, in-auction search", async () => {
    const sold = (await A.client.get(pub("/lots?result=sold", hist))).body;
    expect(sold.items.map((l: { lotNumber: string }) => l.lotNumber).sort()).toEqual(["1", "3"]);
    expect((await A.client.get(pub("/lots?result=unsold", hist))).body.total).toBe(1);
    expect((await A.client.get(pub("/lots?minPrice=1000&maxPrice=2000", hist))).body.items.map((l: { lotNumber: string }) => l.lotNumber)).toEqual(["1"]);
    const sorted = (await A.client.get(pub("/lots?sort=sold_desc", hist))).body.items.map((l: { lotNumber: string }) => l.lotNumber);
    expect(sorted[0]).toBe("1"); // the only published price first, no-price lots last
    expect((await A.client.get(pub("/lots?q=Fictional%20lot%202", fx))).body.items.map((l: { lotNumber: string }) => l.lotNumber)).toEqual(["2"]);
    expect((await A.client.get(pub("/lots?result=bogus", hist))).status).toBe(400);
    expect((await A.client.get(pub("/lots?minPrice=abc", hist))).status).toBe(400);
  });

  it("registration is refused server-side for a historical sale", async () => {
    const res = await A.client.post("/api/v1/me/registrations", { houseSlug: house.slug, auctionSlug: hist.auctionSlug, message: "x" });
    expect(res.status).toBe(409);
    expect(res.body.error.message).toBe("AUCTION_CLOSED");
  });

  /* ------------------------------- favourites ------------------------------- */

  it("favourites: idempotent add, synchronised across sessions, merge without duplicates, remove", async () => {
    expect((await A.client.post("/api/v1/me/favorites", ref("1"))).body).toMatchObject({ created: true });
    expect((await A.client.post("/api/v1/me/favorites", ref("1"))).body).toMatchObject({ created: false });
    expect((await A.client.post("/api/v1/me/favorites", { ...ref("99") })).status).toBe(404);
    // A second device (new session) sees the same favourites.
    const { signIn } = await import("./helpers.js");
    const otherDevice = await signIn(app, A.email);
    const keys = (await otherDevice.get("/api/v1/me/favorites/keys")).body.keys;
    expect(keys).toContain(`${house.slug}/${fx.auctionSlug}/1`);
    const merged = (await otherDevice.post("/api/v1/me/favorites/merge", { items: [ref("1"), ref("2"), ref("2"), ref("77")] })).body;
    expect(merged).toMatchObject({ added: 1, alreadyPresent: 2, unavailable: 1 });
    expect(await prisma.favoriteLot.count({ where: { userId: A.id } })).toBe(2);
    const list = (await A.client.get("/api/v1/me/favorites?when=upcoming")).body;
    expect(list.items.map((f: { lot: { lotNumber: string } }) => f.lot.lotNumber).sort()).toEqual(["1", "2"]);
    expect((await A.client.post("/api/v1/me/favorites/remove", ref("2"))).status).toBe(204);
    expect(await prisma.favoriteLot.count({ where: { userId: A.id } })).toBe(1);
    // Another user never sees A's favourites.
    expect((await B.client.get("/api/v1/me/favorites/keys")).body.keys).toEqual([]);
  });

  /* ------------------------ follows, searches, reminders ------------------------ */

  it("follow a house, save a search (structured criteria only), set a reminder", async () => {
    expect((await A.client.put(`/api/v1/me/following/${house.slug}`, { notifyNewAuctions: true })).status).toBe(204);
    expect((await A.client.get(`/api/v1/me/following/${house.slug}`)).body.following).toBe(true);
    expect((await A.client.put(`/api/v1/me/following/${otherHouse.slug}`, {})).status).toBe(404); // not public
    const s = await A.client.post("/api/v1/me/saved-searches", { name: "Fictional", criteria: { q: "Fictional", house: house.slug } });
    expect(s.status).toBe(201);
    expect(s.body.criteria).toEqual({ q: "Fictional", house: house.slug });
    expect((await A.client.post("/api/v1/me/saved-searches", { name: "x", criteria: {} })).status).toBe(400);
    expect((await A.client.post("/api/v1/me/saved-searches", { name: "x", criteria: { q: "a", sql: "DROP TABLE lot" } })).status).toBe(400);
    expect((await B.client.patch(`/api/v1/me/saved-searches/${s.body.id}`, { name: "steal" })).status).toBe(404);
    expect((await A.client.put(`/api/v1/me/reminders/${house.slug}/${fx.auctionSlug}`, { on: true })).body).toEqual({ reminded: true });
    expect((await A.client.put(`/api/v1/me/reminders/${house.slug}/${hist.auctionSlug}`, { on: true })).status).toBe(409);
  });

  /* ------------------------ notifications from real events ------------------------ */

  it("engine events become notifications: accepted, outbid, leading again — once each", async () => {
    const increments = [{ fromMinor: "0", toMinor: null, incrementMinor: "2500" }];
    expect((await owner.client.put(mng("/bidding-rules"), { increments })).status).toBe(200);
    expect((await owner.client.post(mng("/engine/commands"), { command: "START", idempotencyKey: key("auc") })).body.runState).toBe("OPEN");
    expect((await owner.client.post(mng("/lots/1/engine/commands"), { command: "OPEN", idempotencyKey: key("lot") })).status).toBe(200);
    const bid = (u: TestUser, amountMinor: string) => u.client.post(pub("/lots/1/bids"), { amountMinor, currency: "ILS", idempotencyKey: key("bid") });
    expect((await bid(A, "10000")).body.outcome).toBe("ACCEPTED");
    expect((await bid(B, "12500")).body.outcome).toBe("ACCEPTED");
    expect((await bid(A, "15000")).body.outcome).toBe("ACCEPTED");
    await projector.runOnce();
    const a = (await notes(A)).map((n) => n.type);
    expect(a).toEqual(expect.arrayContaining(["BID_ACCEPTED", "OUTBID", "LEADING_AGAIN", "AUCTION_STARTED"]));
    expect(a.filter((t) => t === "OUTBID")).toHaveLength(1);
    expect((await notes(B, "OUTBID"))).toHaveLength(1);
    // Replaying the projector creates nothing new (durable cursor + unique dedupe key).
    const before = await prisma.notification.count({ where: { userId: { in: [A.id, B.id] } } });
    await projector.runOnce();
    await prisma.notificationCursor.update({ where: { name: "auction_events" }, data: { lastAt: new Date(Date.now() - 3600_000), lastId: null } });
    await projector.runOnce(); // forced replay of the last hour
    expect(await prisma.notification.count({ where: { userId: { in: [A.id, B.id] } } })).toBe(before);
    // The public notification text never contains another bidder's identity.
    const outbid = (await A.client.get("/api/v1/me/notifications?group=bidding")).body.items.find((n: { type: string }) => n.type === "OUTBID");
    expect(JSON.stringify(outbid)).not.toContain(B.id);
    expect(JSON.stringify(outbid)).not.toContain(B.email);
    expect(outbid.target).toMatchObject({ houseSlug: house.slug, auctionSlug: fx.auctionSlug, lotNumber: "1", available: true });
  });

  it("preferences: a type switched off is not recorded; operational vs marketing kept apart", async () => {
    const prefs = await B.client.put("/api/v1/me/notification-preferences", { types: { OUTBID: { inApp: false, email: false } }, marketing: false });
    expect(prefs.status).toBe(200);
    expect(prefs.body.types.OUTBID).toEqual({ inApp: false, email: false });
    expect(prefs.body.types.LOT_WON).toEqual({ inApp: true, email: true });
    const bid = (u: TestUser, amountMinor: string) => u.client.post(pub("/lots/1/bids"), { amountMinor, currency: "ILS", idempotencyKey: key("bid") });
    expect((await bid(B, "17500")).body.outcome).toBe("ACCEPTED");
    expect((await bid(A, "20000")).body.outcome).toBe("ACCEPTED");
    await projector.runOnce();
    expect(await notes(B, "OUTBID")).toHaveLength(1); // only the earlier one
  });

  it("won lot: in-app notification + email delivered by the queue; my wins and my bids from the engine", async () => {
    const close = await owner.client.post(mng("/lots/1/engine/commands"), { command: "CLOSE", idempotencyKey: key("close") });
    expect(close.body.lot.status).toBe("SOLD");
    await projector.runOnce();
    const won = await notes(A, "LOT_WON");
    expect(won).toHaveLength(1);
    expect(won[0]!.emailStatus).toBe("PENDING");
    // The queue is shared with other suites' notifications: drain it in bounded batches (oldest first).
    let sentTotal = 0;
    for (let i = 0; i < 40; i++) {
      const r = await app.get(NotificationsService).deliverEmails();
      sentTotal += r.sent;
      if ((await prisma.notification.findUniqueOrThrow({ where: { id: won[0]!.id } })).emailStatus !== "PENDING") break;
    }
    expect(sentTotal).toBeGreaterThanOrEqual(1);
    expect((await prisma.notification.findUniqueOrThrow({ where: { id: won[0]!.id } })).emailStatus).toBe("SENT");
    expect(await prisma.outboundEmail.count({ where: { toAddress: A.email.toLowerCase(), template: "notification" } })).toBeGreaterThanOrEqual(1);
    const wins = (await A.client.get("/api/v1/me/wins")).body.items;
    expect(wins).toHaveLength(1);
    // Fixture premium 0 → no premium shown; hammer is the engine's.
    expect(wins[0]).toMatchObject({ hammer: { amountMinor: "20000", currency: "ILS" }, status: "AWAITING_SETTLEMENT" });
    const bBids = (await B.client.get("/api/v1/me/bids")).body.items;
    expect(bBids[0]).toMatchObject({ status: "LOST", myHighestBid: { amountMinor: "17500" } });
    expect((await B.client.get("/api/v1/me/wins")).body.total).toBe(0);
    // Public lot shows the authoritative result now.
    const lot = (await A.client.get(pub("/lots/1"))).body;
    expect(lot.result).toEqual({ state: "SOLD", price: { amountMinor: "20000", currency: "ILS" }, priceBasis: "HAMMER" });
  });

  it("notification centre: unread count, mark one, mark all; never another user's notification", async () => {
    const count = (await A.client.get("/api/v1/me/notifications/count")).body.unread;
    expect(count).toBeGreaterThan(0);
    const first = (await A.client.get("/api/v1/me/notifications?unread=1")).body.items[0];
    expect((await B.client.post(`/api/v1/me/notifications/${first.id}/read`)).status).toBe(404);
    expect((await A.client.post(`/api/v1/me/notifications/${first.id}/read`)).status).toBe(204);
    expect((await A.client.get("/api/v1/me/notifications/count")).body.unread).toBe(count - 1);
    expect((await A.client.post("/api/v1/me/notifications/read-all")).body.updated).toBe(count - 1);
    expect((await A.client.get("/api/v1/me/notifications/count")).body.unread).toBe(0);
  });

  it("registration decisions and new auctions of followed houses notify the right users", async () => {
    const reg = await prisma.bidderRegistration.findFirstOrThrow({ where: { auctionId: fx.auctionId, userId: B.id } });
    await prisma.bidderRegistrationEvent.create({ data: { registrationId: reg.id, houseId: house.id, toStatus: "SUSPENDED", fromStatus: "APPROVED" } });
    const fresh = await makeAuction(app, { houseId: house.id, houseSlug: house.slug, lotCount: 1 });
    await prisma.auctionPublicationEvent.create({ data: { id: uuidv7(), auctionId: fresh.auctionId, houseId: house.id, fromStatus: "DRAFT", toStatus: "PUBLISHED" } });
    await projector.runOnce();
    expect(await notes(B, "REGISTRATION_UPDATED")).toHaveLength(1);
    expect(await notes(A, "FOLLOWED_HOUSE_NEW_AUCTION")).toHaveLength(1); // A follows the house
    expect(await notes(B, "FOLLOWED_HOUSE_NEW_AUCTION")).toHaveLength(0);
  });

  /* --------------------------------- inquiries --------------------------------- */

  it("lot questions: stored for the house, rate-limited, tenant-scoped, answer notifies the buyer", async () => {
    const ask = (u: TestUser, message: string) => u.client.post(pub("/lots/2/inquiries"), { message });
    expect((await ask(A, "Is the binding original?")).status).toBe(201);
    expect((await ask(A, "Is the binding original?")).status).toBe(409); // duplicate
    expect((await ask(A, "Second question here")).status).toBe(201);
    expect((await ask(A, "Third question here")).status).toBe(201);
    expect((await ask(A, "Fourth question here")).status).toBe(429);
    expect((await new (await import("./helpers.js")).Client(app).post(pub("/lots/2/inquiries"), { message: "anon question" })).status).toBe(401);
    const list = await owner.client.get(`/api/v1/manage/houses/${house.slug}/inquiries?status=NEW`);
    expect(list.status).toBe(200);
    expect(list.body.items.length).toBeGreaterThanOrEqual(3);
    expect((await outsiderStaff.client.get(`/api/v1/manage/houses/${house.slug}/inquiries`)).status).toBe(404);
    expect((await A.client.get(`/api/v1/manage/houses/${house.slug}/inquiries`)).status).toBe(404);
    const id = list.body.items[0].id;
    expect((await owner.client.patch(`/api/v1/manage/houses/${house.slug}/inquiries/${id}`, { status: "ANSWERED" })).status).toBe(400); // reply required
    expect((await owner.client.patch(`/api/v1/manage/houses/${house.slug}/inquiries/${id}`, { status: "ANSWERED", reply: "Yes, original." })).status).toBe(204);
    const answered = await notes(A, "INQUIRY_ANSWERED");
    expect(answered).toHaveLength(1);
    expect(JSON.stringify(answered[0]!.data)).not.toContain(owner.email);
  });

  /* ------------------------------ management entry ------------------------------ */

  it("management tasks: own memberships only; platform block for super admins only", async () => {
    const t = (await owner.client.get("/api/v1/me/management-tasks")).body;
    expect(t.platform).toBeNull();
    expect(t.houses).toEqual([expect.objectContaining({ houseSlug: house.slug })]);
    expect(t.houses[0].openInquiries).toBeGreaterThanOrEqual(2);
    expect((await A.client.get("/api/v1/me/management-tasks")).body).toEqual({ houses: [], platform: null });
    expect((await admin.client.get("/api/v1/me/management-tasks")).body.platform).toMatchObject({ suspendedHouses: expect.any(Number) });
  });

  it("broadcast administration: super admin only; configuration state without secret values", async () => {
    expect((await owner.client.get("/api/v1/admin/system/broadcasts")).status).toBe(403);
    const r = await admin.client.get("/api/v1/admin/system/broadcasts?test=1");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ provider: "disabled", configured: false, connection: { ok: false, code: "NOT_CONFIGURED" }, usageWindowDays: 30 });
    expect(r.body.config).toMatchObject({ apiKey: false, apiSecret: false });
    expect(Array.isArray(r.body.active) && Array.isArray(r.body.history) && Array.isArray(r.body.usage)).toBe(true);
  });
});
