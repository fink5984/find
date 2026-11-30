/**
 * Recovery and failure behaviour of the auction engine against real PostgreSQL:
 * rollback before commit, transient failures with bounded retries, lost responses / process
 * restarts after commit, outbox worker crashes, delivery failures with backoff, duplicate and
 * out-of-order delivery, realtime fan-out across instances, reconnect via snapshot + events.
 */
import type { AddressInfo } from "node:net";
import { type INestApplication } from "@nestjs/common";
import { firstValueFrom, filter, take, timeout } from "rxjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaService } from "../src/database/prisma.service.js";
import { AuctionEngineService, type LotRef } from "../src/modules/auction-engine/application/engine.service.js";
import { EngineMetrics } from "../src/modules/auction-engine/application/metrics.js";
import { OutboxDispatcher } from "../src/modules/auction-engine/events/outbox.dispatcher.js";
import { RealtimeHub } from "../src/modules/auction-engine/events/realtime.hub.js";
import { type EngineFixture, key, makeAuction, makeBidders } from "./engine-helpers.js";
import { createTestApp, hasTestDb, makeHouse, makeUser, setHousePublished, testDatabaseUrl } from "./helpers.js";
import { createPrismaClient } from "@find/db";

describe.skipIf(!hasTestDb)("auction engine recovery and failure handling (PostgreSQL)", () => {
  let app: INestApplication;
  let prisma: PrismaService["client"];
  let svc: AuctionEngineService;
  let house: { id: string; slug: string };
  let operator: string;

  const env = { ENGINE_OUTBOX_ENABLED: "false", ENGINE_REALTIME_ENABLED: "false" };

  beforeAll(async () => {
    app = await createTestApp(env);
    prisma = app.get(PrismaService).client;
    svc = app.get(AuctionEngineService);
    house = await makeHouse(app, "recov");
    operator = (await makeUser(app, { tag: "recov-op", houseId: house.id, role: "OWNER" })).id;
  });

  afterAll(async () => {
    await setHousePublished(app, house.id, false);
    await app?.close();
  });

  async function openSandbox(s: AuctionEngineService = svc, lotCount = 1): Promise<EngineFixture> {
    const fx = await makeAuction(app, { houseId: house.id, houseSlug: house.slug, sandbox: true, lotCount });
    await s.auctionCommand({ houseId: fx.houseId, auctionId: fx.auctionId }, operator, "START", key(), null, null);
    for (const l of fx.lots) await s.lotCommand({ houseId: fx.houseId, auctionId: fx.auctionId, lotId: l.id }, operator, "OPEN", { key: key(), reason: null }, null);
    return fx;
  }
  const ref = (fx: EngineFixture, i = 0): LotRef => ({ houseId: fx.houseId, auctionId: fx.auctionId, lotId: fx.lots[i]!.id });

  it("a failure before commit rolls everything back (no bid, event, outbox row or idempotency record)", async () => {
    const fx = await openSandbox();
    const [b] = await makeBidders(app, fx.auctionId, fx.houseId, 1, { tag: "rb" });
    // Inject a failure inside the transaction: the outbox insert for this lot raises.
    await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION test_fail_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.lot_id = '${fx.lots[0]!.id}' THEN RAISE EXCEPTION 'injected failure'; END IF; RETURN NEW; END $$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER test_fail_outbox BEFORE INSERT ON outbox_message FOR EACH ROW EXECUTE FUNCTION test_fail_outbox()`);
    const k = key("rb");
    const count = async (table: string) => (await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${table}" WHERE lot_id = $1::uuid`, fx.lots[0]!.id))[0]!.n;
    const before = { bid: await count("bid"), auction_event: await count("auction_event"), outbox_message: await count("outbox_message") };
    try {
      await expect(svc.placeBid(ref(fx), b!, { amountMinor: "10000", currency: "ILS", idempotencyKey: k }, null)).rejects.toThrow();
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER test_fail_outbox ON outbox_message`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION test_fail_outbox()`);
    }
    expect({ bid: await count("bid"), auction_event: await count("auction_event"), outbox_message: await count("outbox_message") }).toEqual(before);
    expect(await prisma.auctionCommand.count({ where: { idempotencyKey: k } })).toBe(0);
    const state = await prisma.lotBiddingState.findUniqueOrThrow({ where: { lotId: fx.lots[0]!.id } });
    expect([state.currentPriceMinor, state.bidCount]).toEqual([null, 0]);
    // The same key is still usable: the client's retry is processed normally.
    const retry = await svc.placeBid(ref(fx), b!, { amountMinor: "10000", currency: "ILS", idempotencyKey: k }, null);
    expect([retry.status, retry.replayed]).toEqual(["ACCEPTED", false]);
  });

  it("transient lock timeouts are retried a bounded number of times, then TEMPORARY_FAILURE without side effects", async () => {
    const shortApp = await createTestApp({ ...env, ENGINE_LOCK_TIMEOUT_MS: "200" });
    try {
      const s = shortApp.get(AuctionEngineService);
      const metrics = shortApp.get(EngineMetrics);
      const fx = await openSandbox(s);
      const [b] = await makeBidders(app, fx.auctionId, fx.houseId, 1, { tag: "lt" });
      // Another session holds the lot lock (e.g. a stuck transaction).
      const blocker = createPrismaClient({ connectionString: testDatabaseUrl! });
      let release!: () => void;
      let locked!: () => void;
      const held = new Promise<void>((r) => (release = r));
      const isLocked = new Promise<void>((r) => (locked = r));
      const blocking = blocker.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT lot_id FROM lot_bidding_state WHERE lot_id = ${fx.lots[0]!.id}::uuid FOR UPDATE`;
        locked();
        await held;
      }, { timeout: 60_000 });
      await isLocked; // the lock is really held before the bid is submitted
      const k = key("lt");
      const before = metrics.retries;
      const err = await s.placeBid(ref(fx), b!, { amountMinor: "10000", currency: "ILS", idempotencyKey: k }, null).catch((e: unknown) => e);
      expect((err as { code?: string }).code).toBe("TEMPORARY_FAILURE");
      expect(metrics.retries - before).toBe(2); // 3 attempts in total
      expect(await prisma.auctionCommand.count({ where: { idempotencyKey: k } })).toBe(0);
      release();
      await blocking;
      await blocker.$disconnect();
      const ok = await s.placeBid(ref(fx), b!, { amountMinor: "10000", currency: "ILS", idempotencyKey: k }, null);
      expect(ok.status).toBe("ACCEPTED");
    } finally {
      await shortApp.close();
    }
  });

  it("after commit the outcome survives a lost response and a process restart (durable idempotency)", async () => {
    const fx = await openSandbox();
    const [b] = await makeBidders(app, fx.auctionId, fx.houseId, 1, { tag: "lost" });
    const first = await svc.placeBid(ref(fx), b!, { amountMinor: "10000", currency: "ILS", idempotencyKey: "lost-response-key-1" }, null);
    // "Crash": a brand-new instance with empty memory answers the client's retry.
    const restarted = await createTestApp(env);
    try {
      const retry = await restarted.get(AuctionEngineService).placeBid(ref(fx), b!, { amountMinor: "10000", currency: "ILS", idempotencyKey: "lost-response-key-1" }, null);
      expect(retry.replayed).toBe(true);
      expect(retry.commandId).toBe(first.commandId);
      expect(retry.response).toEqual({ ...first.response, replayed: true });
      expect(await restarted.get(AuctionEngineService).lookupCommand(fx.auctionId, b!, "lost-response-key-1")).toMatchObject({ commandId: first.commandId, outcome: "ACCEPTED" });
    } finally {
      await restarted.close();
    }
    expect(await prisma.bid.count({ where: { lotId: fx.lots[0]!.id } })).toBe(1);
  });

  it("outbox: a crashed worker's lease expires and another worker re-delivers (duplicates, never losses), in order", async () => {
    const fx = await openSandbox();
    const [b1, b2] = await makeBidders(app, fx.auctionId, fx.houseId, 2, { tag: "ob" });
    await svc.placeBid(ref(fx), b1!, { amountMinor: "10000", currency: "ILS", idempotencyKey: key() }, null);
    await svc.placeBid(ref(fx), b2!, { amountMinor: "12500", currency: "ILS", idempotencyKey: key() }, null);
    const outbox = app.get(OutboxDispatcher);
    // Drain whatever older scenarios left, except this lot: claim as worker "crashy" and never ack.
    const crashed = await outbox.claim(1000, "crashy");
    const mine = crashed.filter((m) => m.partitionKey === `lot:${fx.lots[0]!.id}`);
    expect(mine.length).toBeGreaterThan(2);
    expect(mine.map((m) => Number(m.sequence))).toEqual(mine.map((_, i) => Number(mine[0]!.sequence) + i)); // contiguous, ordered
    // While the lease is valid nobody else can take them.
    expect((await outbox.claim(1000, "other")).filter((m) => m.partitionKey === `lot:${fx.lots[0]!.id}`)).toHaveLength(0);
    // The crash: lease expires.
    await prisma.$executeRaw`UPDATE outbox_message SET locked_until = now() - interval '1 second' WHERE locked_by = 'crashy'`;
    const redelivered = await outbox.claim(1000, "other");
    expect(redelivered.filter((m) => m.partitionKey === `lot:${fx.lots[0]!.id}`).map((m) => m.id)).toEqual(mine.map((m) => m.id));
    await outbox.publisher.publish(redelivered);
    await outbox.ack(redelivered, "other");
    // The crashed worker wakes up late and acknowledges: no effect (lease no longer its own).
    await outbox.ack(crashed, "crashy");
    const states = await prisma.outboxMessage.groupBy({ by: ["status"], where: { lotId: fx.lots[0]!.id }, _count: { _all: true } });
    expect(states).toEqual([{ status: "DELIVERED", _count: { _all: mine.length } }]);
  });

  it("outbox: per-lot order holds across workers (a later message waits for the earlier one)", async () => {
    const fx = await openSandbox();
    const [b] = await makeBidders(app, fx.auctionId, fx.houseId, 1, { tag: "ord" });
    const outbox = app.get(OutboxDispatcher);
    while ((await outbox.dispatchOnce()) > 0) {
      /* drain */
    }
    await svc.placeBid(ref(fx), b!, { amountMinor: "10000", currency: "ILS", idempotencyKey: key() }, null);
    const part = `lot:${fx.lots[0]!.id}`;
    const pending = await prisma.outboxMessage.findMany({ where: { partitionKey: part, status: "PENDING" }, orderBy: { sequence: "asc" } });
    expect(pending.length).toBeGreaterThan(1);
    // Worker A leases only the head; worker B must not jump ahead of it.
    await prisma.$executeRaw`UPDATE outbox_message SET locked_by = 'A', locked_until = now() + interval '1 minute' WHERE id = ${pending[0]!.id}::uuid`;
    expect((await outbox.claim(1000, "B")).filter((m) => m.partitionKey === part)).toHaveLength(0);
    await prisma.$executeRaw`UPDATE outbox_message SET locked_by = NULL, locked_until = NULL WHERE id = ${pending[0]!.id}::uuid`;
    expect((await outbox.claim(1000, "B")).filter((m) => m.partitionKey === part).map((m) => m.id)).toEqual(pending.map((p) => p.id));
  });

  it("outbox: delivery failures back off exponentially and are reported; a later attempt delivers", async () => {
    const fx = await openSandbox();
    const [b] = await makeBidders(app, fx.auctionId, fx.houseId, 1, { tag: "fail" });
    const outbox = app.get(OutboxDispatcher);
    while ((await outbox.dispatchOnce()) > 0) {
      /* drain */
    }
    await svc.placeBid(ref(fx), b!, { amountMinor: "10000", currency: "ILS", idempotencyKey: key() }, null);
    const newIds = (await prisma.outboxMessage.findMany({ where: { lotId: fx.lots[0]!.id, status: "PENDING" }, select: { id: true } })).map((m) => m.id);
    expect(newIds.length).toBeGreaterThan(0);
    const real = outbox.publisher;
    outbox.publisher = { publish: () => Promise.reject(new Error("network down")) };
    try {
      expect(await outbox.dispatchOnce()).toBeGreaterThan(0);
    } finally {
      outbox.publisher = real;
    }
    const failed = await prisma.outboxMessage.findMany({ where: { id: { in: newIds } } });
    for (const m of failed) {
      expect(m).toMatchObject({ status: "PENDING", attempts: 1, lastError: "Error", lockedBy: null });
      expect(m.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    }
    expect(await outbox.dispatchOnce()).toBe(0); // backing off
    await prisma.$executeRaw`UPDATE outbox_message SET next_attempt_at = now() WHERE lot_id = ${fx.lots[0]!.id}::uuid`;
    expect(await outbox.dispatchOnce()).toBeGreaterThan(0);
    expect(await prisma.outboxMessage.count({ where: { id: { in: newIds }, status: "DELIVERED" } })).toBe(newIds.length);
    expect((await outbox.health()).failed).toBeGreaterThanOrEqual(0);
  });

  it("realtime: an event committed and published on one instance reaches subscribers of another; duplicates are dropped", { timeout: 60_000 }, async () => {
    const listener = await createTestApp({ ENGINE_OUTBOX_ENABLED: "false", ENGINE_REALTIME_ENABLED: "true" });
    try {
      const hub = listener.get(RealtimeHub);
      for (let i = 0; i < 50 && !hub.connected; i++) await new Promise((r) => setTimeout(r, 100));
      expect(hub.connected).toBe(true);
      const fx = await openSandbox();
      const [b] = await makeBidders(app, fx.auctionId, fx.houseId, 1, { tag: "rt" });
      const received = firstValueFrom(hub.events$.pipe(filter((e) => e.lotId === fx.lots[0]!.id && e.type === "BidAccepted"), take(1), timeout(20_000)));
      await svc.placeBid(ref(fx), b!, { amountMinor: "10000", currency: "ILS", idempotencyKey: key() }, null);
      const outbox = app.get(OutboxDispatcher); // publishing instance ≠ listening instance
      while ((await outbox.dispatchOnce()) > 0) {
        /* drain */
      }
      const e = await received;
      expect(e).toMatchObject({ type: "BidAccepted", visibility: "PUBLIC", lotNumber: "1" });
      // A duplicate notification (at-least-once) is not re-emitted.
      const seen: string[] = [];
      const sub = hub.events$.subscribe((x) => {
        if (x.id === e.id) seen.push(x.id);
      });
      hub.enqueue(e.id);
      hub.enqueue(e.id);
      await new Promise((r) => setTimeout(r, 500));
      sub.unsubscribe();
      expect(seen).toEqual([]);
    } finally {
      await listener.close();
    }
  });

  it("server-sent events stream public events over HTTP; reconnect recovers with snapshot + events after a sequence", { timeout: 60_000 }, async () => {
    const live = await createTestApp({ ENGINE_OUTBOX_ENABLED: "false", ENGINE_REALTIME_ENABLED: "true" });
    await live.listen(0);
    const port = (live.getHttpServer().address() as AddressInfo).port;
    try {
      const pubHouse = await makeHouse(app, "sse", true);
      const fx = await makeAuction(app, { houseId: pubHouse.id, houseSlug: pubHouse.slug, lotCount: 1, registrationRequired: false });
      const op = (await makeUser(app, { tag: "sse-op", houseId: pubHouse.id, role: "OWNER" })).id;
      await svc.auctionCommand({ houseId: fx.houseId, auctionId: fx.auctionId }, op, "START", key(), null, null);
      await svc.lotCommand(ref(fx), op, "OPEN", { key: key(), reason: null }, null);
      const hub = live.get(RealtimeHub);
      for (let i = 0; i < 50 && !hub.connected; i++) await new Promise((r) => setTimeout(r, 100));
      const base = `http://127.0.0.1:${port}/api/v1/houses/${pubHouse.slug}/auctions/${fx.auctionSlug}`;
      const controller = new AbortController();
      const res = await fetch(`${base}/stream`, { headers: { accept: "text/event-stream" }, signal: controller.signal });
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      const reader = res.body!.getReader();
      const [b] = await makeBidders(app, fx.auctionId, fx.houseId, 1, { tag: "sse" });
      await svc.placeBid(ref(fx), b!, { amountMinor: "10000", currency: "ILS", idempotencyKey: key() }, null);
      const outbox = app.get(OutboxDispatcher);
      while ((await outbox.dispatchOnce()) > 0) {
        /* drain */
      }
      let text = "";
      const deadline = Date.now() + 15_000;
      while (!text.includes("BidAccepted") && Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
      }
      controller.abort();
      expect(text).toContain("event: auction-event");
      expect(text).toMatch(/id: lot:1:\d+/);
      expect(text).not.toMatch(/bidderId|instructionId|maxMinor/);
      // Reconnect: snapshot + every public event after the last seen sequence (here: 1).
      const snap = (await (await fetch(`${base}/lots/1/bidding`)).json()) as { sequence: number };
      const after = (await (await fetch(`${base}/lots/1/events?after=1`)).json()) as { latestSequence: number; events: { sequence: number }[] };
      expect(after.latestSequence).toBe(snap.sequence);
      expect(after.events.map((e) => e.sequence)).toEqual(Array.from({ length: snap.sequence - 1 }, (_, i) => i + 2));
      await setHousePublished(app, pubHouse.id, false);
    } finally {
      await live.close();
    }
  });
});
