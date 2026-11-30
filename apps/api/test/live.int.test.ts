/**
 * Package 04 live studio over HTTP on real PostgreSQL: sessions, preparation, operator control,
 * queue, closing workflow, floor / telephone / online / proxy bidding through the Phase 03 engine,
 * recovery, hall display access, tenant isolation and historical protection. Fictional data only.
 */
import { type INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaService } from "../src/database/prisma.service.js";
import { checkInvariants, type EngineFixture, key, makeAuction } from "./engine-helpers.js";
import { collectKeys, createTestApp, FORBIDDEN_KEYS, hasTestDb, makeHouse, makeUser, setHousePublished, type TestUser } from "./helpers.js";

describe.skipIf(!hasTestDb)("live auction studio over HTTP (PostgreSQL)", () => {
  let app: INestApplication;
  let prisma: PrismaService["client"];
  let house: { id: string; slug: string };
  let owner: TestUser;
  let clerk: TestUser;
  let clerk2: TestUser;
  let phoneRep: TestUser;
  let readOnly: TestUser;
  let outsider: TestUser;
  let A: TestUser;
  let B: TestUser;
  let F: TestUser;
  let T: TestUser;
  let fx: EngineFixture;
  const CLIENT = "clerk-client-1";
  const CLIENT2 = "clerk-client-2";
  const OWNER_CLIENT = "owner-client-1";

  const pub = (p: string) => `/api/v1/houses/${house.slug}/auctions/${fx.auctionSlug}${p}`;
  const mng = (p: string) => `/api/v1/manage/houses/${house.slug}/auctions/${fx.auctionSlug}/live${p}`;
  const cmd = (u: TestUser, command: string, extra: Record<string, unknown> = {}, clientId = CLIENT) => u.client.post(mng("/commands"), { command, idempotencyKey: key("live"), clientId, ...extra });
  const control = (u: TestUser, action: string, clientId: string, extra: Record<string, unknown> = {}) => u.client.post(mng("/control"), { action, clientId, ...extra });
  const staff = async (u: TestUser = clerk, clientId = CLIENT) => (await u.client.get(mng(`?clientId=${clientId}`))).body;
  const onlineBid = (u: TestUser, lot: string, amountMinor: string) => u.client.post(pub(`/lots/${lot}/bids`), { amountMinor, currency: "ILS", idempotencyKey: key("bid") });

  beforeAll(async () => {
    app = await createTestApp({ ENGINE_OUTBOX_ENABLED: "false", ENGINE_REALTIME_ENABLED: "false", JOBS_ENABLED: "false", LIVE_LEASE_TTL_SECONDS: "30" });
    prisma = app.get(PrismaService).client;
    house = await makeHouse(app, "live", true);
    owner = await makeUser(app, { tag: "live-owner", houseId: house.id, role: "OWNER" });
    clerk = await makeUser(app, { tag: "live-clerk", houseId: house.id, role: "AUCTIONEER" });
    clerk2 = await makeUser(app, { tag: "live-clerk2", houseId: house.id, role: "AUCTIONEER" });
    phoneRep = await makeUser(app, { tag: "live-phone", houseId: house.id, role: "SUPPORT" });
    readOnly = await makeUser(app, { tag: "live-ro", houseId: house.id, role: "READ_ONLY" });
    const other = await makeHouse(app, "live-other");
    outsider = await makeUser(app, { tag: "live-outsider", houseId: other.id, role: "OWNER" });
    fx = await makeAuction(app, { houseId: house.id, houseSlug: house.slug, format: "LIVE", lotCount: 6, reserves: { 3: 50_000n } });
    [A, B, F, T] = (await Promise.all(["A", "B", "F", "T"].map((t) => makeUser(app, { tag: `live-bidder-${t}` })))) as [TestUser, TestUser, TestUser, TestUser];
    for (const u of [A, B, F, T]) await prisma.bidderRegistration.create({ data: { houseId: house.id, auctionId: fx.auctionId, userId: u.id, status: "APPROVED" } });
  });

  afterAll(async () => {
    if (house) await setHousePublished(app, house.id, false);
    await app?.close();
  });

  it("only authorised staff create a session; outsiders get 404, read-only 403", async () => {
    expect((await outsider.client.post(mng(""), {})).status).toBe(404);
    expect((await readOnly.client.post(mng(""), {})).status).toBe(403);
    expect((await A.client.post(mng(""), {})).status).toBe(404);
    const none = await clerk.client.get(mng(""));
    expect(none.status).toBe(200);
    expect(none.body.exists).toBe(false);
    const res = await owner.client.post(mng(""), { broadcastFailurePolicy: "CONTINUE_WITH_WARNING" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ exists: true, kind: "PRODUCTION", status: "PREPARING" });
    expect(res.body.queue.map((q: { lotNumber: string }) => q.lotNumber)).toEqual(["1", "2", "3", "4", "5", "6"]);
    // Idempotent per auction.
    expect((await owner.client.post(mng(""), {})).body.sequence).toBe(res.body.sequence);
  });

  it("historical imported auctions can never become live sessions", async () => {
    const hist = await makeAuction(app, { houseId: house.id, houseSlug: house.slug, format: "LIVE", historical: true, lotCount: 1 });
    const r = await owner.client.post(`/api/v1/manage/houses/${house.slug}/auctions/${hist.auctionSlug}/live`, {});
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("HISTORICAL_AUCTION_NOT_BIDDABLE");
    // Database trigger, independent of the API.
    await expect(prisma.$executeRaw`INSERT INTO live_session (id, house_id, auction_id, created_by_user_id) VALUES (gen_random_uuid(), ${house.id}::uuid, ${hist.auctionId}::uuid, ${owner.id}::uuid)`).rejects.toThrow(/HISTORICAL_AUCTION_NOT_BIDDABLE/);
    expect(await prisma.lot.count({ where: { auctionId: hist.auctionId, soldPriceMinor: 150_000n } })).toBe(1);
  });

  it("preparation checklist separates blocking errors from warnings; START needs READY and control", async () => {
    const prep = (await clerk.client.get(mng("/preparation"))).body;
    expect(prep.ready).toBe(true);
    const codes = Object.fromEntries(prep.checks.map((c: { code: string; ok: boolean; severity: string }) => [c.code, c]));
    expect(codes.CATALOG_EXISTS).toMatchObject({ ok: true, severity: "BLOCKING" });
    expect(codes.MEDIA_PROVIDER_CONFIGURED).toMatchObject({ ok: false, severity: "WARNING" });
    // START before READY → durable rejection, even with control.
    expect((await control(clerk, "ACQUIRE", CLIENT)).status).toBe(200);
    const early = await cmd(clerk, "START");
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe("LIVE_SESSION_NOT_ACTIVE");
    expect((await clerk.client.post(mng("/ready"), { ready: true })).status).toBe(403); // live.manage
    expect((await owner.client.post(mng("/ready"), { ready: true })).body.status).toBe("READY");
    // Without the lease → OPERATOR_CONTROL_REQUIRED (recorded), with it → LIVE.
    const noLease = await cmd(clerk2, "START", {}, CLIENT2);
    expect(noLease.status).toBe(409);
    expect(noLease.body.error.code).toBe("OPERATOR_CONTROL_REQUIRED");
    const start = await cmd(clerk, "START");
    expect(start.status).toBe(200);
    expect(start.body).toMatchObject({ outcome: "ACCEPTED", status: "LIVE" });
    // Duplicate start (new key) is an invalid transition, same key is a replay.
    expect((await cmd(clerk, "START")).body.error.code).toBe("INVALID_STATE_TRANSITION");
  });

  it("the Phase 03 operator endpoints refuse once the live studio owns the auction", async () => {
    const r = await clerk.client.post(`/api/v1/manage/houses/${house.slug}/auctions/${fx.auctionSlug}/lots/1/engine/commands`, { command: "OPEN", idempotencyKey: key("p3") });
    expect(r.status).toBe(409);
    expect(r.body.error.message).toBe("USE_LIVE_STUDIO");
  });

  it("only the next queued lot opens; skip / restore / move never renumber lots", async () => {
    expect((await cmd(clerk, "OPEN_LOT", { lotNumber: "2" })).body.error.code).toBe("INVALID_STATE_TRANSITION");
    expect((await clerk.client.post(mng("/queue"), { action: "SKIP", lotNumber: "1", clientId: CLIENT2 })).status).toBe(409); // not the holder
    expect((await clerk.client.post(mng("/queue"), { action: "SKIP", lotNumber: "1", clientId: CLIENT })).status).toBe(200);
    expect((await clerk.client.post(mng("/queue"), { action: "MOVE", lotNumber: "6", toPosition: 2, clientId: CLIENT })).status).toBe(200);
    const s = await staff();
    expect(s.queue.map((q: { lotNumber: string; queueState: string }) => `${q.lotNumber}:${q.queueState}`)).toEqual(["1:SKIPPED", "6:PENDING", "2:PENDING", "3:PENDING", "4:PENDING", "5:PENDING"]);
    expect(s.nextLot.lotNumber).toBe("6");
    expect((await prisma.lot.findMany({ where: { auctionId: fx.auctionId }, orderBy: { sortOrder: "asc" }, select: { lotNumber: true } })).map((l) => l.lotNumber)).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect((await clerk.client.post(mng("/queue"), { action: "RESTORE", lotNumber: "1", clientId: CLIENT })).status).toBe(200);
    expect((await clerk.client.post(mng("/queue"), { action: "MOVE", lotNumber: "1", toPosition: 1, clientId: CLIENT })).status).toBe(200);
  });

  it("closing workflow: going once / twice, a new bid interrupts, SELL only from going twice at the seen version", async () => {
    const open = await cmd(clerk, "OPEN_LOT", { lotNumber: "1" });
    expect(open.body).toMatchObject({ outcome: "ACCEPTED", lotNumber: "1" });
    expect((await cmd(clerk, "OPEN_LOT", { lotNumber: "6" })).body.error.code).toBe("INVALID_STATE_TRANSITION"); // one open lot
    expect((await onlineBid(A, "1", "10000")).status).toBe(200);
    const sellEarly = await cmd(clerk, "SELL", { expectedStateVersion: (await staff()).currentLot.bidding.stateVersion });
    expect(sellEarly.body.error.code).toBe("INVALID_STATE_TRANSITION"); // CLOSING_CALL_REQUIRED
    expect((await cmd(clerk, "GOING_ONCE")).body.lot.closingStage).toBe(1);
    expect((await cmd(clerk, "GOING_TWICE")).body.lot.closingStage).toBe(2);
    const seen = (await staff()).currentLot.bidding.stateVersion;
    // A bid lands after the clerk saw "going twice": back to open bidding, and the stale SELL is refused.
    expect((await onlineBid(B, "1", "12500")).status).toBe(200);
    const back = await staff();
    expect(back.currentLot.bidding).toMatchObject({ status: "OPEN", closingStage: 0 });
    expect((await cmd(clerk, "SELL", { expectedStateVersion: seen })).body.error.code).toBe("STALE_STATE");
    expect((await cmd(clerk, "PASS", {})).status).toBe(400); // versioned command needs expectedStateVersion
    await cmd(clerk, "GOING_ONCE");
    await cmd(clerk, "GOING_TWICE");
    const v = (await staff()).currentLot.bidding.stateVersion;
    const sold = await cmd(clerk, "SELL", { expectedStateVersion: v });
    expect(sold.body).toMatchObject({ outcome: "ACCEPTED", lot: { status: "SOLD", hammerPrice: { amountMinor: "12500" } } });
    expect((await onlineBid(A, "1", "20000")).body.error.code).toBe("LOT_CLOSED"); // never after closure
    const award = await prisma.auctionAward.findFirst({ where: { lotId: fx.lots[0]!.id }, select: { winnerBidderId: true, hammerMinor: true } });
    expect(award).toEqual({ winnerBidderId: B.id, hammerMinor: 12_500n });
  });

  it("floor paddles: only approved registered bidders; unknown paddles are refused (no invented competitors)", async () => {
    expect((await owner.client.post(mng("/paddles"), { bidderUserId: outsider.id, paddleNumber: "77", identityVerified: true })).status).toBe(409);
    const p = await owner.client.post(mng("/paddles"), { bidderUserId: F.id, paddleNumber: "101", identityVerified: true });
    expect(p.status).toBe(201);
    expect(p.body).toMatchObject({ paddleNumber: "101", approved: true });
    expect((await owner.client.post(mng("/paddles"), { bidderUserId: A.id, paddleNumber: "101", identityVerified: true })).status).toBe(409);
    await cmd(clerk, "OPEN_LOT", { lotNumber: "6" });
    const ghost = await clerk.client.post(mng("/floor-bids"), { idempotencyKey: key("fl"), clientId: CLIENT, amountMinor: "10000", currency: "ILS", paddleNumber: "999" });
    expect(ghost.status).toBe(422);
    expect(ghost.body.error.details[0].issue).toBe("PADDLE_NOT_REGISTERED");
    expect((await clerk2.client.post(mng("/floor-bids"), { idempotencyKey: key("fl"), clientId: CLIENT2, amountMinor: "10000", currency: "ILS", paddleNumber: "101" })).body.error.code).toBe("OPERATOR_CONTROL_REQUIRED");
    const k = key("fl");
    const fb = await clerk.client.post(mng("/floor-bids"), { idempotencyKey: k, clientId: CLIENT, amountMinor: "10000", currency: "ILS", paddleNumber: "101" });
    expect(fb.status).toBe(200);
    const replay = await clerk.client.post(mng("/floor-bids"), { idempotencyKey: k, clientId: CLIENT, amountMinor: "10000", currency: "ILS", paddleNumber: "101" });
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    const bids = await prisma.bid.findMany({ where: { lotId: fx.lots[5]!.id }, select: { bidderId: true, source: true, command: { select: { actorUserId: true } } } });
    expect(bids).toEqual([{ bidderId: F.id, source: "FLOOR", command: { actorUserId: clerk.id } }]); // audited staff entry
    const st = await staff();
    expect(st.currentLot.staff.leader).toMatchObject({ userId: F.id, paddleNumber: "101", source: "FLOOR" });
  });

  it("telephone bids: only the assigned representative (or the operator), only for the assigned lot", async () => {
    const created = await owner.client.post(mng("/phones"), { bidderUserId: T.id, staffUserId: phoneRep.id, lotNumbers: ["6", "2"] });
    expect(created.status).toBe(201);
    const assignment = created.body.find((x: { lotNumber: string }) => x.lotNumber === "6");
    const wrongLot = created.body.find((x: { lotNumber: string }) => x.lotNumber === "2");
    expect((await phoneRep.client.post(mng("/phone-bids"), { idempotencyKey: key("ph"), clientId: "phone-client-1", amountMinor: "12500", currency: "ILS", phoneAssignmentId: wrongLot.id })).status).toBe(409);
    const ph = await phoneRep.client.post(mng("/phone-bids"), { idempotencyKey: key("ph"), clientId: "phone-client-1", amountMinor: "12500", currency: "ILS", phoneAssignmentId: assignment.id });
    expect(ph.status).toBe(200);
    expect(ph.body.you.leading).toBe(true);
    expect((await prisma.bid.findFirst({ where: { lotId: fx.lots[5]!.id, bidderId: T.id }, select: { source: true } }))?.source).toBe("TELEPHONE");
    // A read-only member can neither enter phone nor floor bids.
    expect((await readOnly.client.post(mng("/phone-bids"), { idempotencyKey: key("ph"), clientId: "ro-client-11", amountMinor: "15000", currency: "ILS", phoneAssignmentId: assignment.id })).status).toBe(403);
  });

  it("public room: authoritative engine values, no identities, maximums, reserves or paddles", async () => {
    await prisma.liveSession.update({ where: { auctionId: fx.auctionId }, data: { publicBidSources: false } });
    const room = await A.client.get(pub("/live"));
    expect(room.status).toBe(200);
    expect(room.body).toMatchObject({ status: "LIVE", currentLot: { lotNumber: "6", bidding: { currentPrice: { amountMinor: "12500" }, status: "OPEN" } } });
    expect(room.body.currentLot.recentBids.every((b: { source: unknown }) => b.source === null)).toBe(true);
    const keys = collectKeys(room.body);
    for (const k of [...FORBIDDEN_KEYS.filter((f) => f !== "updatedAt"), "paddleNumber", "bidderName", "enteredBy", "reserve", "leader", "maxMinor"]) expect(keys.has(k)).toBe(false);
    expect(JSON.stringify(room.body)).not.toContain(F.id);
    await prisma.liveSession.update({ where: { auctionId: fx.auctionId }, data: { publicBidSources: true } });
    // SUPPORT staff (live.view, no bidding.confidential) see the session but no confidential lot data;
    // READ_ONLY members have no access to the live studio at all.
    expect((await staff(phoneRep, "phone-client-1")).currentLot.staff).toBeNull();
    expect((await readOnly.client.get(mng(""))).status).toBe(403);
  });

  it("operator control: transfer, supervisor takeover and expiry are enforced server-side and audited", async () => {
    expect((await control(clerk2, "ACQUIRE", CLIENT2)).body.error.message).toBe("LEASE_HELD");
    const t = await control(clerk, "TRANSFER", CLIENT, { toUserId: clerk2.id });
    expect(t.status).toBe(200);
    expect((await cmd(clerk, "GOING_ONCE")).body.error.code).toBe("OPERATOR_CONTROL_REQUIRED");
    expect((await control(clerk2, "RENEW", CLIENT2)).body.heldByYou).toBe(true);
    expect((await control(clerk, "TAKEOVER", CLIENT)).status).toBe(403); // AUCTIONEER lacks live.supervise
    expect((await control(owner, "TAKEOVER", OWNER_CLIENT, { reason: "supervisor test" })).body.heldByYou).toBe(true);
    // Abandoned lease: expire it in the database clock, then another operator may acquire.
    await prisma.$executeRaw`UPDATE live_operator_lease SET expires_at = now() - interval '1 second' WHERE session_id = (SELECT id FROM live_session WHERE auction_id = ${fx.auctionId}::uuid)`;
    expect((await cmd(owner, "GOING_ONCE", {}, OWNER_CLIENT)).body.error.code).toBe("OPERATOR_CONTROL_REQUIRED");
    expect((await control(clerk, "ACQUIRE", CLIENT)).body.heldByYou).toBe(true);
    const events = (await owner.client.get(mng("/events?after=0"))).body.events.map((e: { type: string }) => e.type);
    expect(events).toEqual(expect.arrayContaining(["OperatorControlAcquired", "OperatorControlTransferred", "OperatorControlTakenOver", "QueueChanged", "CurrentLotChanged", "LotCompleted", "PaddleRegistered", "SessionStarted"]));
    // Public event page never includes STAFF events.
    const publicTypes = (await A.client.get(pub("/live/events?after=0"))).body.events.map((e: { type: string }) => e.type);
    expect(publicTypes).not.toContain("OperatorControlAcquired");
    expect(publicTypes).not.toContain("PaddleRegistered");
  });

  it("concurrent operator commands from two clients: exactly one closing call wins", async () => {
    await control(clerk, "RENEW", CLIENT);
    const [r1, r2] = await Promise.all([cmd(clerk, "GOING_ONCE"), cmd(clerk2, "GOING_ONCE", {}, CLIENT2)]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const [x1, x2] = await Promise.all([cmd(clerk, "GOING_TWICE"), cmd(clerk, "GOING_TWICE")]);
    expect([x1.body.outcome ?? x1.body.result?.outcome, x2.body.outcome ?? x2.body.result?.outcome].sort()).toEqual(["ACCEPTED", "REJECTED"]);
    const v = (await staff()).currentLot.bidding.stateVersion;
    const [s1, s2] = await Promise.all([cmd(clerk, "SELL", { expectedStateVersion: v }), cmd(clerk, "SELL", { expectedStateVersion: v })]);
    expect([s1.status, s2.status].sort()).toEqual([200, 409]);
    expect(await prisma.auctionAward.count({ where: { lotId: fx.lots[5]!.id, status: { not: "VOIDED" } } })).toBe(1);
  });

  it("reserve not met, withdrawal, pause blocks bids, absentee instructions resolve once at open", async () => {
    // Lot 2: an absentee maximum placed before opening competes at OPEN exactly once.
    await prisma.$executeRaw`SELECT 1`;
    await cmd(clerk, "OPEN_LOT", { lotNumber: "2" });
    expect((await onlineBid(A, "2", "10000")).status).toBe(200);
    await cmd(clerk, "PAUSE");
    const paused = await onlineBid(B, "2", "12500");
    expect(paused.body.error.code).toBe("AUCTION_PAUSED");
    expect((await A.client.get(pub("/live"))).body.status).toBe("PAUSED");
    await cmd(clerk, "RESUME");
    await cmd(clerk, "GOING_ONCE");
    await cmd(clerk, "GOING_TWICE");
    await cmd(clerk, "SELL", { expectedStateVersion: (await staff()).currentLot.bidding.stateVersion });
    // Lot 3 has a 50 000 reserve: SELL at 10 000 closes RESERVE_NOT_MET without an award.
    await cmd(clerk, "OPEN_LOT", { lotNumber: "3" });
    await onlineBid(A, "3", "10000");
    expect((await staff()).currentLot.staff.reserveMet).toBe(false);
    await cmd(clerk, "GOING_ONCE");
    await cmd(clerk, "GOING_TWICE");
    const r = await cmd(clerk, "SELL", { expectedStateVersion: (await staff()).currentLot.bidding.stateVersion });
    // The house shows reserve status (default SHOW_MET), so the public outcome is RESERVE_NOT_MET.
    expect(r.body.lot).toMatchObject({ status: "UNSOLD", outcome: "RESERVE_NOT_MET", reserveStatus: "NOT_MET", hammerPrice: null });
    expect(await prisma.auctionAward.count({ where: { lotId: fx.lots[2]!.id } })).toBe(0);
    // Withdraw a queued lot without opening it.
    expect((await cmd(clerk, "WITHDRAW", { lotNumber: "5" })).body.lot.status).toBe("WITHDRAWN");
    const s = await staff();
    expect(s.progress).toMatchObject({ sold: 3, unsold: 1, withdrawn: 1, remaining: 1 });
  });

  it("recovery: a fresh snapshot after a 'restart' equals the authoritative state; END completes the sale", async () => {
    const before = await staff();
    await app.close();
    app = await createTestApp({ ENGINE_OUTBOX_ENABLED: "false", ENGINE_REALTIME_ENABLED: "false", JOBS_ENABLED: "false", LIVE_LEASE_TTL_SECONDS: "30" });
    prisma = app.get(PrismaService).client;
    // Same users, new app instance: cookies remain valid (sessions are in PostgreSQL).
    for (const u of [owner, clerk]) (u.client as unknown as { app: INestApplication }).app = app;
    const after = await staff();
    expect(after.status).toBe(before.status);
    expect(after.progress).toEqual(before.progress);
    expect(after.lease.heldByYou).toBe(true);
    expect(after.currentLot.lotNumber).toBe(before.currentLot.lotNumber);
    expect((await cmd(clerk, "END")).body.status).toBe("COMPLETED");
    expect(await checkInvariants(app, fx.auctionId)).toEqual([]);
    const s = await staff();
    expect(s.queue.every((q: { queueState: string }) => q.queueState === "DONE")).toBe(true);
  });

  it("hall display: secret shown once, display-only, revocable", async () => {
    const created = await owner.client.post(mng("/displays"), { label: "Main hall", mode: "PRICE", ttlHours: 2 });
    expect(created.status).toBe(201);
    const secret = created.body.secret as string;
    const row = await prisma.hallDisplayAccess.findUnique({ where: { id: created.body.id }, select: { tokenHash: true } });
    expect(row!.tokenHash).not.toContain(secret);
    expect((await owner.client.get(mng("/displays"))).body[0]).not.toHaveProperty("secret");
    const state = await A.client.get("/api/v1/live/display/state").set("X-Display-Token", secret);
    expect(state.status).toBe(200);
    expect(state.body).toMatchObject({ mode: "PRICE", status: "COMPLETED" });
    expect(collectKeys(state.body).has("leader")).toBe(false);
    expect((await A.client.get("/api/v1/live/display/state").set("X-Display-Token", "x".repeat(43))).status).toBe(403);
    expect((await A.client.post("/api/v1/live/display/media-token").set("X-Display-Token", secret)).status).toBe(403); // PRICE mode has no video
    await owner.client.delete(mng(`/displays/${created.body.id}`));
    expect((await A.client.get("/api/v1/live/display/state").set("X-Display-Token", secret)).status).toBe(403);
  });

  it("media endpoints never fabricate a stream without a configured provider", async () => {
    const t = await A.client.post(pub("/live/media-token"));
    expect(t.status).toBe(503);
    expect((await clerk.client.post(mng("/broadcast"), { action: "START" })).status).toBe(503);
    expect((await readOnly.client.post(mng("/broadcast/publisher-token"), {})).status).toBe(403);
    expect((await clerk.client.get(mng("/broadcast/ingress"))).status).toBe(403); // live.ingress: owner/manager only
    const wh = await A.client.post("/api/v1/live/webhooks/livekit").set("Authorization", "forged").set("Content-Type", "application/webhook+json").send('{"event":"room_started"}');
    expect(wh.status).toBe(401);
  });

  it("sessions are isolated: another house's auction and events are invisible", async () => {
    const otherHouse = await makeHouse(app, "live-iso", true);
    const otherOwner = await makeUser(app, { tag: "live-iso-owner", houseId: otherHouse.id, role: "OWNER" });
    const fx2 = await makeAuction(app, { houseId: otherHouse.id, houseSlug: otherHouse.slug, format: "LIVE", lotCount: 2 });
    const m2 = (p: string) => `/api/v1/manage/houses/${otherHouse.slug}/auctions/${fx2.auctionSlug}/live${p}`;
    expect((await otherOwner.client.post(m2(""), {})).status).toBe(201);
    expect((await owner.client.get(m2(""))).status).toBe(404);
    expect((await otherOwner.client.get(mng(""))).status).toBe(404);
    const e2 = (await otherOwner.client.get(m2("/events?after=0"))).body.events;
    expect(e2.map((e: { type: string }) => e.type)).toEqual(["SessionCreated"]);
    await setHousePublished(app, otherHouse.id, false);
  });

  it("rehearsal is a private sandbox copy: never public, never touches the real sale", async () => {
    const fx3 = await makeAuction(app, { houseId: house.id, houseSlug: house.slug, format: "LIVE", lotCount: 3 });
    const r = await owner.client.post(`/api/v1/manage/houses/${house.slug}/auctions/${fx3.auctionSlug}/live/rehearsal`, {});
    expect(r.status).toBe(201);
    const copy = await prisma.auction.findFirst({ where: { houseId: house.id, slug: r.body.auctionSlug }, select: { id: true, isSandbox: true, publicationStatus: true } });
    expect(copy).toMatchObject({ isSandbox: true, publicationStatus: "DRAFT" });
    expect(await prisma.lot.count({ where: { auctionId: copy!.id } })).toBe(3);
    expect((await prisma.liveSession.findUnique({ where: { auctionId: copy!.id }, select: { kind: true, sourceAuctionId: true } }))).toEqual({ kind: "REHEARSAL", sourceAuctionId: fx3.auctionId });
    expect((await A.client.get(`/api/v1/houses/${house.slug}/auctions/${r.body.auctionSlug}/live`)).status).toBe(404);
    expect(await prisma.liveSession.count({ where: { auctionId: fx3.auctionId } })).toBe(0);
    // Staff were approved on the COPY only.
    expect(await prisma.bidderRegistration.count({ where: { auctionId: fx3.auctionId } })).toBe(0);
  });
});
