import { type INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaService } from "../src/database/prisma.service.js";
import { OutboxDispatcher } from "../src/modules/auction-engine/events/outbox.dispatcher.js";
import { checkInvariants, type EngineFixture, key, makeAuction } from "./engine-helpers.js";
import { collectKeys, createTestApp, hasTestDb, makeHouse, makeUser, setHousePublished, type TestUser } from "./helpers.js";

describe.skipIf(!hasTestDb)("auction engine over HTTP (PostgreSQL)", () => {
  let app: INestApplication;
  let prisma: PrismaService["client"];
  let house: { id: string; slug: string };
  let owner: TestUser;
  let auctioneer: TestUser;
  let viewer: TestUser;
  let outsiderStaff: TestUser;
  let A: TestUser;
  let B: TestUser;
  let C: TestUser;
  let P: TestUser;
  let S: TestUser;
  let R: TestUser;
  let N: TestUser;
  let fx: EngineFixture;

  const pub = (path: string) => `/api/v1/houses/${house.slug}/auctions/${fx.auctionSlug}${path}`;
  const mng = (path: string) => `/api/v1/manage/houses/${house.slug}/auctions/${fx.auctionSlug}${path}`;
  const bid = (u: TestUser, lot: string, amountMinor: string, extra: Record<string, unknown> = {}) => u.client.post(pub(`/lots/${lot}/bids`), { amountMinor, currency: "ILS", idempotencyKey: key("bid"), ...extra });
  const maxBid = (u: TestUser, lot: string, maxAmountMinor: string, extra: Record<string, unknown> = {}) => u.client.put(pub(`/lots/${lot}/max-bid`), { maxAmountMinor, currency: "ILS", idempotencyKey: key("max"), ...extra });
  const lotCmd = (u: TestUser, lot: string, command: string, extra: Record<string, unknown> = {}) => u.client.post(mng(`/lots/${lot}/engine/commands`), { command, idempotencyKey: key("lot"), ...extra });
  const auctionCmd = (u: TestUser, command: string, extra: Record<string, unknown> = {}) => u.client.post(mng("/engine/commands"), { command, idempotencyKey: key("auc"), ...extra });

  beforeAll(async () => {
    app = await createTestApp({ ENGINE_OUTBOX_ENABLED: "false", ENGINE_REALTIME_ENABLED: "false" });
    prisma = app.get(PrismaService).client;
    house = await makeHouse(app, "engine", true);
    owner = await makeUser(app, { tag: "eng-owner", houseId: house.id, role: "OWNER" });
    auctioneer = await makeUser(app, { tag: "eng-auctioneer", houseId: house.id, role: "AUCTIONEER" });
    viewer = await makeUser(app, { tag: "eng-viewer", houseId: house.id, role: "READ_ONLY" });
    const otherHouse = await makeHouse(app, "engine-other");
    outsiderStaff = await makeUser(app, { tag: "eng-outsider", houseId: otherHouse.id, role: "OWNER" });
    fx = await makeAuction(app, { houseId: house.id, houseSlug: house.slug, format: "LIVE", lotCount: 6, reserves: { 3: 50_000n } });
    const bidders = await Promise.all(["A", "B", "C", "P", "S", "R", "N"].map((t) => makeUser(app, { tag: `bidder-${t}` })));
    [A, B, C, P, S, R, N] = bidders as [TestUser, TestUser, TestUser, TestUser, TestUser, TestUser, TestUser];
    const reg = (u: TestUser, status: "APPROVED" | "PENDING" | "SUSPENDED" | "REVOKED") => prisma.bidderRegistration.create({ data: { houseId: house.id, auctionId: fx.auctionId, userId: u.id, status } });
    await Promise.all([reg(A, "APPROVED"), reg(B, "APPROVED"), reg(C, "APPROVED"), reg(P, "PENDING"), reg(S, "SUSPENDED"), reg(R, "REVOKED")]);
  });

  afterAll(async () => {
    if (house) await setHousePublished(app, house.id, false);
    await app?.close();
  });

  it("refuses bids before the house initialises bidding (recorded as a rejection)", async () => {
    const res = await bid(A, "1", "10000");
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ENGINE_NOT_INITIALIZED");
    expect(res.body.result).toMatchObject({ outcome: "REJECTED", code: "ENGINE_NOT_INITIALIZED" });
    expect((await A.client.get(pub("/bidding"))).body.auction.engineEnabled).toBe(false);
  });

  it("staff version the bidding rules; the public sees no confidential inputs", async () => {
    const increments = [
      { fromMinor: "0", toMinor: "50000", incrementMinor: "2500" },
      { fromMinor: "50000", toMinor: null, incrementMinor: "5000" },
    ];
    expect((await auctioneer.client.put(mng("/bidding-rules"), { increments })).status).toBe(403);
    const bad = await owner.client.put(mng("/bidding-rules"), { increments: [{ fromMinor: "0", toMinor: "50000", incrementMinor: "2500" }, { fromMinor: "60000", toMinor: null, incrementMinor: "5000" }] });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details[0].issue).toMatch(/GAP_OR_OVERLAP/);
    const ok = await owner.client.put(mng("/bidding-rules"), { increments, maxBidMinor: "10000000", reserveVisibility: "SHOW_MET" });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ version: 2, currency: "ILS", reserveVisibility: "SHOW_MET", tiePolicy: "EARLIEST_SEQUENCE" });
    const rules = (await N.client.get(pub("/bidding-rules"))).body;
    expect(rules.version).toBe(2);
    expect(rules.increments).toEqual(increments);
    expect(Object.keys(rules)).not.toContain("defaultPerLotLimit");
  });

  it("advance bidding: direct and maximum bids before the sale; the maximum stays private", async () => {
    expect((await auctionCmd(viewer, "ENABLE_PRE_BIDDING")).status).toBe(403);
    const enable = await auctionCmd(auctioneer, "ENABLE_PRE_BIDDING");
    expect(enable.status).toBe(200);
    expect(enable.body.runState).toBe("PRE_BIDDING");
    const snap = (await N.client.get(pub("/lots/1/bidding"))).body;
    expect(snap).toMatchObject({ status: "PRE_BIDDING", acceptingAdvanceBids: true, nextMinimumBid: { amountMinor: "10000" } });

    const a = await bid(A, "1", "10000");
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ outcome: "ACCEPTED", you: { leading: true }, lot: { currentPrice: { amountMinor: "10000" } } });
    const b = await maxBid(B, "1", "30000");
    expect(b.body).toMatchObject({ outcome: "ACCEPTED", you: { leading: true, maxBid: { amountMinor: "30000" } }, lot: { currentPrice: { amountMinor: "12500" } } });
    const pubSnap = await N.client.get(pub("/bidding"));
    expect(JSON.stringify(pubSnap.body)).not.toContain("30000");
    const history = (await N.client.get(pub("/lots/1/bids"))).body;
    expect(history.map((h: { type: string; source: string }) => [h.type, h.source])).toEqual([
      ["AUTOMATIC", "ABSENTEE"],
      ["DIRECT", "ABSENTEE"],
    ]);
    expect(JSON.stringify(history)).not.toContain("30000");
  });

  it("rejects pending, suspended, revoked and unregistered bidders", async () => {
    const codes = await Promise.all([P, S, R, N].map(async (u) => (await bid(u, "1", "15000")).body.error.code));
    expect(codes).toEqual(["BIDDER_NOT_APPROVED", "BIDDER_SUSPENDED", "BIDDER_NOT_APPROVED", "BIDDER_NOT_APPROVED"]);
    const revoked = await bid(R, "1", "15000");
    expect(revoked.status).toBe(403);
  });

  it("a LIVE sale runs one lot at a time", async () => {
    expect((await auctionCmd(auctioneer, "START")).body.runState).toBe("OPEN");
    expect((await lotCmd(auctioneer, "1", "OPEN")).body.lot.status).toBe("OPEN");
    const second = await lotCmd(auctioneer, "2", "OPEN");
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("INVALID_STATE_TRANSITION");
  });

  it("direct bids are validated server-side (amount, precision, currency, minimum, increments)", async () => {
    const off = await bid(C, "1", "16000");
    expect([off.status, off.body.error.code]).toEqual([422, "INVALID_AMOUNT"]);
    const precision = await bid(C, "1", "15000.5");
    expect([precision.status, precision.body.error.code, precision.body.error.details[0].issue]).toEqual([422, "INVALID_AMOUNT", "PRECISION"]);
    const zero = await bid(C, "1", "0");
    expect(zero.body.error.details[0].issue).toBe("ZERO");
    const negative = await bid(C, "1", "-15000");
    expect(negative.body.error.details[0].issue).toBe("NEGATIVE");
    const currency = await bid(C, "1", "15000", { currency: "USD" });
    expect([currency.status, currency.body.error.code]).toEqual([422, "INVALID_CURRENCY"]);
    const low = await bid(C, "1", "12500");
    expect([low.status, low.body.error.code]).toEqual([422, "BID_TOO_LOW"]);
    expect(low.body.result.lot.nextMinimumBid).toEqual({ amountMinor: "15000", currency: "ILS" });
    expect(JSON.stringify(low.body)).not.toContain("30000"); // never leaks the competing maximum

    const answered = await bid(C, "1", "15000");
    expect(answered.body).toMatchObject({ outcome: "ACCEPTED", you: { leading: false, outbid: true }, lot: { currentPrice: { amountMinor: "17500" } } });
    const stale = await bid(C, "1", "20000", { expectedStateVersion: 1 });
    expect(stale.body.error.code).toBe("STALE_STATE");
    const top = await bid(C, "1", "35000");
    expect(top.body).toMatchObject({ outcome: "ACCEPTED", you: { leading: true }, lot: { currentPrice: { amountMinor: "35000" } } });
  });

  it("idempotency: identical retries replay the committed result; a reused key with another amount conflicts", async () => {
    const k = key("idem");
    const body = { amountMinor: "37500", currency: "ILS", idempotencyKey: k };
    const first = await A.client.post(pub("/lots/1/bids"), body);
    expect(first.status).toBe(200);
    const again = await A.client.post(pub("/lots/1/bids"), body);
    expect(again.status).toBe(200);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(again.body.commandId).toBe(first.body.commandId);
    expect(again.body.replayed).toBe(true);
    const conflict = await A.client.post(pub("/lots/1/bids"), { ...body, amountMinor: "40000" });
    expect([conflict.status, conflict.body.error.code]).toEqual([409, "IDEMPOTENCY_CONFLICT"]);
    const bids = await prisma.bid.count({ where: { lotId: fx.lots[0]!.id, amountMinor: 37_500n } });
    expect(bids).toBe(1);
    // Recovery after a lost response: look the outcome up by key.
    const lookup = await A.client.get(pub(`/commands/${k}`));
    expect(lookup.body).toMatchObject({ found: true, result: { commandId: first.body.commandId, outcome: "ACCEPTED" } });
    expect((await B.client.get(pub(`/commands/${k}`))).body.found).toBe(false); // scoped to the actor
  });

  it("bidder-private status and public history never expose identities or maximums", async () => {
    expect((await A.client.get(pub("/lots/1/me"))).body).toMatchObject({ leading: true, lastBid: { amountMinor: "37500" } });
    expect((await B.client.get(pub("/lots/1/me"))).body).toMatchObject({ leading: false, outbid: true, instructionStatus: "EXHAUSTED" });
    const hist = (await A.client.get(pub("/lots/1/bids"))).body;
    expect(hist[0]).toMatchObject({ isYou: true, amount: { amountMinor: "37500" } });
    const keys = collectKeys(hist);
    for (const k of ["bidderId", "userId", "email", "maxMinor", "instructionId", "id"]) expect(keys.has(k)).toBe(false);
    const events = (await N.client.get(pub("/lots/1/events?after=0"))).body;
    expect(events.events.length).toBeGreaterThan(3);
    expect(events.events.map((e: { sequence: number }) => e.sequence)).toEqual(events.events.map((_: unknown, i: number) => i + 1));
    const raw = JSON.stringify(events);
    expect(raw).not.toMatch(/bidderId|instructionId|30000|leaderBidderId/);
  });

  it("operator commands need permission and stay inside the tenant", async () => {
    expect((await lotCmd(viewer, "1", "PAUSE")).status).toBe(403);
    expect((await outsiderStaff.client.post(mng("/lots/1/engine/commands"), { command: "PAUSE", idempotencyKey: key() })).status).toBe(404);
    expect((await A.client.post(mng("/lots/1/engine/commands"), { command: "PAUSE", idempotencyKey: key() })).status).toBe(404);
    expect((await lotCmd(auctioneer, "1", "REOPEN")).status).toBe(403); // REOPEN needs auction.correct
    expect((await auctioneer.client.get(mng("/engine"))).body.lots[0].activeInstructions).toBeDefined(); // auctioneer is confidential
    expect((await viewer.client.get(mng("/engine"))).body.lots[0].activeInstructions).toBeUndefined();
  });

  it("closing creates exactly one award; repeated closes replay or are rejected; no bid after closure", async () => {
    const k = key("close");
    const close = await auctioneer.client.post(mng("/lots/1/engine/commands"), { command: "CLOSE", idempotencyKey: k });
    expect(close.body.lot).toMatchObject({ status: "SOLD", outcome: "SOLD", hammerPrice: { amountMinor: "37500" } });
    const replay = await auctioneer.client.post(mng("/lots/1/engine/commands"), { command: "CLOSE", idempotencyKey: k });
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    const again = await lotCmd(auctioneer, "1", "CLOSE");
    expect([again.status, again.body.error.code]).toEqual([409, "INVALID_STATE_TRANSITION"]);
    expect(await prisma.auctionAward.count({ where: { lotId: fx.lots[0]!.id } })).toBe(1);
    const late = await bid(B, "1", "40000");
    expect([late.status, late.body.error.code]).toEqual([409, "LOT_CLOSED"]);
    expect((await auctioneer.client.get(mng("/engine"))).body.awards).toEqual([expect.objectContaining({ lotNumber: "1", hammerPrice: { amountMinor: "37500", currency: "ILS" }, status: "AWAITING_SETTLEMENT" })]);
    expect((await lotCmd(owner, "1", "REOPEN")).body.error.code).toBe("INVALID_STATE_TRANSITION"); // a SOLD lot is never reopened
  });

  it("reserve: confidential, not met → no sale; selling below it needs authorisation, policy and a reason", async () => {
    await lotCmd(auctioneer, "3", "OPEN");
    await bid(A, "3", "40000");
    const snap = (await N.client.get(pub("/lots/3/bidding"))).body;
    expect(snap.reserveStatus).toBe("NOT_MET");
    expect(JSON.stringify(snap)).not.toContain("50000");
    const closed = await lotCmd(auctioneer, "3", "CLOSE");
    expect(closed.body.lot).toMatchObject({ status: "UNSOLD", outcome: "RESERVE_NOT_MET" });
    expect(await prisma.auctionAward.count({ where: { lotId: fx.lots[2]!.id } })).toBe(0);

    expect((await lotCmd(owner, "3", "REOPEN")).body.lot.status).toBe("OPEN");
    expect((await lotCmd(auctioneer, "3", "CLOSE", { sellBelowReserve: true, reason: "Consignor agreed" })).status).toBe(403);
    expect((await lotCmd(owner, "3", "CLOSE", { sellBelowReserve: true })).status).toBe(400); // reason required
    const noPolicy = await lotCmd(owner, "3", "CLOSE", { sellBelowReserve: true, reason: "Consignor agreed" });
    expect([noPolicy.status, noPolicy.body.error.code]).toEqual([409, "INVALID_STATE_TRANSITION"]);
    const policy = await owner.client.put(mng("/bidding-rules"), { auctioneerOverridePolicy: "RESERVE_OVERRIDE_WITH_AUTHORIZATION", reason: "Allow documented consignor overrides" });
    expect(policy.status).toBe(200);
    const sold = await lotCmd(owner, "3", "CLOSE", { sellBelowReserve: true, reason: "Consignor agreed by phone" });
    expect(sold.body.lot).toMatchObject({ status: "SOLD", hammerPrice: { amountMinor: "40000" } });
    const award = await prisma.auctionAward.findFirstOrThrow({ where: { lotId: fx.lots[2]!.id } });
    expect(award.belowReserveOverride).toBe(true);
    expect(await prisma.administrativeCorrection.count({ where: { lotId: fx.lots[2]!.id, correctionType: "RESERVE_OVERRIDE" } })).toBe(1);
  });

  it("rules that would change existing commitments are locked after bidding started", async () => {
    const res = await owner.client.put(mng("/bidding-rules"), { increments: [{ fromMinor: "0", toMinor: null, incrementMinor: "100" }], reason: "Try to change increments" });
    expect([res.status, res.body.error.code]).toEqual([409, "RULES_LOCKED"]);
    const noReason = await owner.client.put(mng("/bidding-rules"), { absenteeBids: false });
    expect(noReason.status).toBe(400);
    // Catalogue edits cannot move prices or status under the engine.
    const lot2 = fx.lots[1]!;
    const edit = await owner.client.patch(`/api/v1/manage/houses/${house.slug}/auctions/${fx.auctionSlug}/lots/${lot2.id}`, { status: "WITHDRAWN" });
    expect([edit.status, edit.body.error.message]).toEqual([409, "USE_AUCTION_ENGINE"]);
    const price = await owner.client.patch(`/api/v1/manage/houses/${house.slug}/auctions/${fx.auctionSlug}/lots/${fx.lots[0]!.id}`, { reservePriceMinor: "1" });
    expect([price.status, price.body.error.message]).toEqual([409, "PRICING_LOCKED_AFTER_BIDDING_STARTED"]);
    const cancelPub = await owner.client.post(`/api/v1/manage/houses/${house.slug}/auctions/${fx.auctionSlug}/cancel`, { note: "test" });
    expect(cancelPub.body.error.message).toBe("USE_AUCTION_ENGINE_CANCEL");
  });

  it("pausing the auction stops bidding; resuming restores it; withdraw and pass end lots", async () => {
    await lotCmd(auctioneer, "4", "OPEN");
    expect((await auctionCmd(auctioneer, "PAUSE")).body.runState).toBe("PAUSED");
    const paused = await bid(A, "4", "10000");
    expect([paused.status, paused.body.error.code]).toEqual([409, "AUCTION_PAUSED"]);
    await auctionCmd(auctioneer, "RESUME");
    expect((await bid(A, "4", "10000")).body.outcome).toBe("ACCEPTED");
    expect((await lotCmd(auctioneer, "4", "PASS")).body.lot).toMatchObject({ status: "UNSOLD", outcome: "UNSOLD" });
    expect((await lotCmd(auctioneer, "5", "WITHDRAW")).body.lot.status).toBe("WITHDRAWN");
    expect((await bid(A, "5", "10000")).body.error.code).toBe("LOT_CLOSED");
    expect((await lotCmd(auctioneer, "5", "OPEN")).body.error.code).toBe("INVALID_STATE_TRANSITION");
  });

  it("per-lot and aggregate limits are enforced from the approval record", async () => {
    const regC = await prisma.bidderRegistration.findFirstOrThrow({ where: { auctionId: fx.auctionId, userId: C.id } });
    const set = await owner.client.post(`/api/v1/manage/houses/${house.slug}/registrations/${regC.id}/decision`, { action: "set_limit", perLotLimitMinor: "20000" });
    expect(set.body.perLotLimit).toEqual({ amountMinor: "20000", currency: "ILS" });
    await lotCmd(auctioneer, "6", "OPEN");
    const over = await bid(C, "6", "22500");
    expect([over.status, over.body.error.code]).toEqual([422, "BIDDING_LIMIT_EXCEEDED"]);
    expect((await bid(C, "6", "20000")).body.outcome).toBe("ACCEPTED");

    const mine = (await A.client.get(pub("/me"))).body;
    expect(mine).toMatchObject({ eligible: true, registrationStatus: "APPROVED", exposure: { committed: { amountMinor: "77500" } } }); // 37500 + 40000 won
    const regA = await prisma.bidderRegistration.findFirstOrThrow({ where: { auctionId: fx.auctionId, userId: A.id } });
    await owner.client.post(`/api/v1/manage/houses/${house.slug}/registrations/${regA.id}/decision`, { action: "set_limit", biddingLimitMinor: "100000" });
    const tooMuch = await maxBid(A, "6", "25000"); // 77500 + 25000 > 100000
    expect([tooMuch.status, tooMuch.body.error.code]).toEqual([422, "BIDDING_LIMIT_EXCEEDED"]);
    expect((await maxBid(A, "6", "22500")).body.outcome).toBe("ACCEPTED"); // exactly 100000
    expect((await A.client.get(pub("/me"))).body.exposure).toMatchObject({ committed: { amountMinor: "100000" }, available: { amountMinor: "0" } });
  });

  it("corrections are elevated, audited and recompute the lot deterministically", async () => {
    const hist = (await N.client.get(pub("/lots/6/bids"))).body as { sequence: number; amount: { amountMinor: string }; type: string }[];
    const leading = hist[0]!; // A's automatic 22500
    expect((await auctioneer.client.post(mng("/lots/6/corrections"), { type: "VOID_BID", bidSequence: leading.sequence, reason: "Entered in error", idempotencyKey: key() })).status).toBe(403);
    const res = await owner.client.post(mng("/lots/6/corrections"), { type: "VOID_BID", bidSequence: leading.sequence, reason: "Entered in error", idempotencyKey: key() });
    expect(res.status).toBe(200);
    // A's maximum (22500) still competes against C's standing 20000 → A leads again at 22500? No:
    // the void removed A's automatic bid; A's instruction remains active and re-resolves.
    expect(res.body.lot.currentPrice).toEqual({ amountMinor: "22500", currency: "ILS" });
    const after = (await N.client.get(pub("/lots/6/bids"))).body as { voided: boolean }[];
    expect(after.some((b) => b.voided)).toBe(true);
    const correction = await prisma.administrativeCorrection.findFirstOrThrow({ where: { lotId: fx.lots[5]!.id, correctionType: "VOID_BID" } });
    expect(correction).toMatchObject({ reason: "Entered in error", financialImpact: "NONE" });
    // VOID_AWARD after closure is flagged for settlement review, and the lot is not reopened.
    const va = await owner.client.post(mng("/lots/1/corrections"), { type: "VOID_AWARD", reason: "Buyer withdrew under terms", idempotencyKey: key() });
    expect(va.body.lot).toMatchObject({ status: "UNSOLD" });
    expect(await prisma.auctionAward.count({ where: { lotId: fx.lots[0]!.id, status: "VOIDED" } })).toBe(1);
    expect((await prisma.administrativeCorrection.findFirstOrThrow({ where: { lotId: fx.lots[0]!.id, correctionType: "VOID_AWARD" } })).financialImpact).toBe("SETTLEMENT_REVIEW_REQUIRED");
    // Accepted bids are never deleted or edited: the database refuses it.
    await expect(prisma.$executeRaw`DELETE FROM bid WHERE lot_id = ${fx.lots[0]!.id}::uuid`).rejects.toThrow(/APPEND_ONLY/);
    await expect(prisma.$executeRaw`UPDATE bid SET amount_minor = 1 WHERE lot_id = ${fx.lots[0]!.id}::uuid`).rejects.toThrow(/APPEND_ONLY/);
    await expect(prisma.$executeRaw`UPDATE auction_event SET event_type = 'X' WHERE auction_id = ${fx.auctionId}::uuid`).rejects.toThrow(/APPEND_ONLY/);
  });

  it("the outbox delivers every committed event (at-least-once) and staff see private events only with permission", async () => {
    const outbox = app.get(OutboxDispatcher);
    while ((await outbox.dispatchOnce()) > 0) {
      /* drain the outbox */
    }
    const pending = await prisma.outboxMessage.count({ where: { auctionId: fx.auctionId, status: { not: "DELIVERED" } } });
    expect(pending).toBe(0);
    const events = await prisma.auctionEvent.count({ where: { auctionId: fx.auctionId } });
    expect(await prisma.outboxMessage.count({ where: { auctionId: fx.auctionId } })).toBe(events);
    const ownerEvents = (await owner.client.get(mng("/engine/events?lot=1&limit=500"))).body as { payload: { private?: unknown } }[];
    expect(ownerEvents.some((e) => e.payload.private)).toBe(true);
    const viewerEvents = (await viewer.client.get(mng("/engine/events?lot=1&limit=500"))).body as { payload: { private?: unknown } }[];
    expect(viewerEvents.some((e) => e.payload.private)).toBe(false);
  });

  it("imported historical auctions reject every bid type and every engine command", async () => {
    const hist = await makeAuction(app, { houseId: house.id, houseSlug: house.slug, historical: true, lotCount: 2 });
    const hp = (p: string) => `/api/v1/houses/${house.slug}/auctions/${hist.auctionSlug}${p}`;
    const hm = (p: string) => `/api/v1/manage/houses/${house.slug}/auctions/${hist.auctionSlug}${p}`;
    const responses = await Promise.all([
      A.client.post(hp("/lots/1/bids"), { amountMinor: "200000", currency: "ILS", idempotencyKey: key() }),
      A.client.put(hp("/lots/1/max-bid"), { maxAmountMinor: "200000", currency: "ILS", idempotencyKey: key() }),
      A.client.post(hp("/lots/1/max-bid/cancel"), { idempotencyKey: key() }),
      owner.client.post(hm("/engine/commands"), { command: "START", idempotencyKey: key() }),
      owner.client.post(hm("/lots/1/engine/commands"), { command: "REOPEN", idempotencyKey: key() }),
      owner.client.post(hm("/lots/1/engine/commands"), { command: "OPEN", idempotencyKey: key() }),
      owner.client.put(hm("/bidding-rules"), { absenteeBids: true }),
    ]);
    for (const r of responses) expect([r.status, r.body.error.code]).toEqual([409, "HISTORICAL_AUCTION_NOT_BIDDABLE"]);
    for (const table of ["auction_command", "auction_execution", "lot_bidding_state", "bid", "proxy_instruction", "auction_award", "auction_event"]) {
      const rows = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${table}" WHERE auction_id = $1::uuid`, hist.auctionId);
      expect(rows[0]!.n).toBe(0n);
    }
    const lot = await prisma.lot.findFirstOrThrow({ where: { auctionId: hist.auctionId, lotNumber: "1" } });
    expect([lot.status, lot.soldPriceMinor]).toEqual(["SOLD", 150_000n]);
    const detail = await request(app.getHttpServer()).get(hp("/lots/1"));
    expect(detail.body.soldPrice).toEqual({ amountMinor: "150000", currency: "ILS" });
    // Defence in depth: the database itself refuses engine rows for a historical auction.
    await expect(prisma.$executeRaw`INSERT INTO lot_bidding_state (lot_id, house_id, auction_id, currency) VALUES (${lot.id}::uuid, ${house.id}::uuid, ${hist.auctionId}::uuid, 'ILS')`).rejects.toThrow(/HISTORICAL_AUCTION_NOT_BIDDABLE/);
  });

  it("every authoritative invariant holds at the end", async () => {
    expect(await checkInvariants(app, fx.auctionId)).toEqual([]);
  });
});
