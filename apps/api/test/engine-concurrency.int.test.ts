/**
 * Real PostgreSQL concurrency tests of the auction engine (no mocks). Commands are fired
 * concurrently through the application service (the same path the HTTP controllers use), against
 * isolated sandbox auctions in the dedicated test database. After every scenario the authoritative
 * invariants are checked with SQL (test/engine-helpers.ts#checkInvariants).
 *
 * Results (submitted / accepted / rejected / failed per scenario) are appended to
 * .local/engine-concurrency-report.json for docs/AUCTION_TEST_REPORT.md.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaService } from "../src/database/prisma.service.js";
import type { CommandResult } from "../src/modules/auction-engine/application/command-processor.js";
import { AuctionEngineService, type LotRef } from "../src/modules/auction-engine/application/engine.service.js";
import { EngineQueries } from "../src/modules/auction-engine/application/queries.service.js";
import { DEFAULT_SCHEDULE } from "../src/modules/auction-engine/domain/increments.js";
import { lockBidderExclusive } from "../src/modules/auction-engine/infrastructure/engine.repository.js";
import { checkInvariants, type EngineFixture, key, makeAuction, makeBidders } from "./engine-helpers.js";
import { createTestApp, hasTestDb, makeHouse, makeUser } from "./helpers.js";

interface Tally {
  scenario: string;
  /** Client jobs (a bidder job may submit several commands while outbid). */
  submitted: number;
  accepted: number;
  rejected: Record<string, number>;
  failed: Record<string, number>;
  ms: number;
  /** Authoritative per-command counts from auction_command (filled after the scenario). */
  commands?: { total: number; accepted: number; rejected: Record<string, number>; bids: number };
}

const report: Tally[] = [];

async function fire<T>(scenario: string, jobs: (() => Promise<CommandResult<T>>)[]): Promise<{ tally: Tally; results: (CommandResult<T> | null)[] }> {
  const t0 = performance.now();
  const tally: Tally = { scenario, submitted: jobs.length, accepted: 0, rejected: {}, failed: {}, ms: 0 };
  const results = await Promise.all(
    jobs.map(async (job) => {
      try {
        const r = await job();
        if (r.status === "ACCEPTED") tally.accepted++;
        else tally.rejected[r.code!] = (tally.rejected[r.code!] ?? 0) + 1;
        return r;
      } catch (error) {
        const code = (error as { code?: string }).code ?? (error as Error).name;
        tally.failed[code] = (tally.failed[code] ?? 0) + 1;
        return null;
      }
    }),
  );
  tally.ms = Math.round(performance.now() - t0);
  report.push(tally);
  return { tally, results };
}

describe.skipIf(!hasTestDb)("auction engine concurrency (real PostgreSQL)", () => {
  let app: INestApplication;
  let app2: INestApplication;
  let svc: AuctionEngineService;
  let svc2: AuctionEngineService;
  let queries: EngineQueries;
  let prisma: PrismaService["client"];
  let house: { id: string; slug: string };
  let operator: string;

  const env = { ENGINE_OUTBOX_ENABLED: "false", ENGINE_REALTIME_ENABLED: "false", DATABASE_POOL_MAX: "20", ENGINE_MAX_CONCURRENT_COMMANDS: "16" };

  beforeAll(async () => {
    app = await createTestApp(env);
    app2 = await createTestApp(env); // a second backend instance: own pool, own gate, own caches
    svc = app.get(AuctionEngineService);
    svc2 = app2.get(AuctionEngineService);
    queries = app.get(EngineQueries);
    prisma = app.get(PrismaService).client;
    house = await makeHouse(app, "conc");
    operator = (await makeUser(app, { tag: "conc-operator", houseId: house.id, role: "OWNER" })).id;
  });

  afterAll(async () => {
    mkdirSync(path.resolve(import.meta.dirname, "../../../.local"), { recursive: true });
    writeFileSync(path.resolve(import.meta.dirname, "../../../.local/engine-concurrency-report.json"), JSON.stringify({ at: new Date().toISOString(), scenarios: report }, null, 2));
    await app2?.close();
    await app?.close();
  });

  async function sandbox(lotCount: number, opts: { format?: "LIVE" | "TIMED"; reserves?: Record<number, bigint> } = {}): Promise<EngineFixture> {
    const fx = await makeAuction(app, { houseId: house.id, houseSlug: house.slug, sandbox: true, lotCount, format: opts.format ?? "TIMED", reserves: opts.reserves });
    const start = await svc.auctionCommand({ houseId: fx.houseId, auctionId: fx.auctionId }, operator, "START", key("start"), null, null);
    expect(start.status).toBe("ACCEPTED");
    for (const l of fx.lots) expect((await svc.lotCommand({ houseId: fx.houseId, auctionId: fx.auctionId, lotId: l.id }, operator, "OPEN", { key: key("open"), reason: null }, null)).status).toBe("ACCEPTED");
    return fx;
  }

  const ref = (fx: EngineFixture, i = 0): LotRef => ({ houseId: fx.houseId, auctionId: fx.auctionId, lotId: fx.lots[i]!.id });

  /** Records the authoritative per-command outcome counts of the last scenario. */
  async function recordCommands(auctionId: string): Promise<void> {
    const rows = await prisma.$queryRaw<{ status: string; code: string | null; n: bigint }[]>`
      SELECT status::text AS status, rejection_code AS code, count(*) AS n FROM auction_command
       WHERE auction_id = ${auctionId}::uuid AND command_type IN ('PLACE_BID', 'SET_MAX_BID', 'CANCEL_MAX_BID') GROUP BY 1, 2`;
    const bids = await prisma.bid.count({ where: { auctionId } });
    const rejected: Record<string, number> = {};
    for (const r of rows) if (r.status === "REJECTED") rejected[r.code!] = Number(r.n);
    report[report.length - 1]!.commands = { total: rows.reduce((a, r) => a + Number(r.n), 0), accepted: Number(rows.find((r) => r.status === "ACCEPTED")?.n ?? 0n), rejected, bids };
  }

  /** One bidder: read the snapshot, bid the next minimum, retry while outbid (bounded). */
  const bidder = (s: AuctionEngineService, lot: LotRef, userId: string, attempts = 3) => async () => {
    let last: CommandResult<unknown> | null = null;
    for (let i = 0; i < attempts; i++) {
      const snap = await queries.lotSnapshot(prisma, lot.auctionId, lot.lotId);
      // A real client may still submit after the lot closed (stale view): the engine decides.
      const amount = snap.nextMinimumBid?.amountMinor ?? snap.currentPrice?.amountMinor ?? snap.openingBid.amountMinor;
      last = await s.placeBid(lot, userId, { amountMinor: amount, currency: "ILS", idempotencyKey: key("b") }, null);
      if (last.status === "ACCEPTED" || (last.code !== "BID_TOO_LOW" && last.code !== "ALREADY_LEADING")) break;
    }
    return last!;
  };

  for (const n of [10, 50, 100]) {
    it(`${n} simultaneous bidders on one lot: one authoritative winner, contiguous sequences`, { timeout: 180_000 }, async () => {
      const fx = await sandbox(1);
      const ids = await makeBidders(app, fx.auctionId, fx.houseId, n, { tag: `n${n}` });
      const { tally } = await fire(`${n} bidders, same lot (bid next minimum, ≤3 attempts each)`, ids.map((id) => bidder(svc, ref(fx), id) as () => Promise<CommandResult<unknown>>));
      expect(tally.failed).toEqual({});
      expect(tally.accepted).toBeGreaterThan(0);
      await recordCommands(fx.auctionId);
      expect(await checkInvariants(app, fx.auctionId)).toEqual([]);
      const accepted = await prisma.bid.count({ where: { lotId: fx.lots[0]!.id } });
      const state = await prisma.lotBiddingState.findUniqueOrThrow({ where: { lotId: fx.lots[0]!.id } });
      expect(state.bidCount).toBe(accepted);
      // With "bid the next minimum" every accepted bid is exactly one increment above the previous.
      const amounts = (await prisma.bid.findMany({ where: { lotId: fx.lots[0]!.id }, orderBy: { lotSequence: "asc" }, select: { amountMinor: true } })).map((b) => b.amountMinor);
      for (let i = 1; i < amounts.length; i++) expect(amounts[i]).toBe(DEFAULT_SCHEDULE.nextAbove(amounts[i - 1]!));
    });
  }

  it("500 concurrent mixed commands on 5 lots, split across two backend instances", { timeout: 300_000 }, async () => {
    const fx = await sandbox(5);
    const ids = await makeBidders(app, fx.auctionId, fx.houseId, 100, { tag: "mix" });
    const rand = (k: number) => Math.floor(Math.random() * k);
    const jobs = Array.from({ length: 500 }, (_, i) => {
      const s = i % 2 === 0 ? svc : svc2;
      const lot = ref(fx, rand(5));
      const user = ids[rand(100)]!;
      const amount = DEFAULT_SCHEDULE.nextAbove(10_000n + BigInt(rand(40)) * 2_500n); // on the ladder
      return () => (i % 3 === 0 ? s.setMaxBid(lot, user, { maxAmountMinor: (amount + 25_000n).toString(), currency: "ILS", idempotencyKey: key("m") }, null) : s.placeBid(lot, user, { amountMinor: amount.toString(), currency: "ILS", idempotencyKey: key("d") }, null));
    });
    const { tally } = await fire("500 mixed direct/maximum commands, 5 lots, 100 bidders, 2 instances", jobs as (() => Promise<CommandResult<unknown>>)[]);
    expect(tally.failed).toEqual({});
    expect(tally.accepted + Object.values(tally.rejected).reduce((a, b) => a + b, 0)).toBe(500);
    await recordCommands(fx.auctionId);
    expect(report[report.length - 1]!.commands!.total).toBe(500);
    expect(await checkInvariants(app, fx.auctionId)).toEqual([]);
  });

  it("50 competing maximum bids resolve to the top two authorisations (winner pays runner-up + increment)", { timeout: 180_000 }, async () => {
    const fx = await sandbox(1);
    const ids = await makeBidders(app, fx.auctionId, fx.houseId, 50, { tag: "prx" });
    const pick = () => DEFAULT_SCHEDULE.ceilToLadder(20_000n + BigInt(Math.floor(Math.random() * 400_000)), 10_000n);
    const { tally } = await fire("50 maximum bids, same lot", ids.map((id) => () => svc.setMaxBid(ref(fx), id, { maxAmountMinor: pick().toString(), currency: "ILS", idempotencyKey: key("p") }, null)) as (() => Promise<CommandResult<unknown>>)[]);
    expect(tally.failed).toEqual({});
    const instr = await prisma.proxyInstruction.findMany({ where: { lotId: fx.lots[0]!.id }, select: { bidderId: true, maxMinor: true, prioritySequence: true, status: true } });
    instr.sort((a, b) => (a.maxMinor !== b.maxMinor ? (a.maxMinor > b.maxMinor ? -1 : 1) : a.prioritySequence < b.prioritySequence ? -1 : 1));
    const [w, r] = instr;
    const state = await prisma.lotBiddingState.findUniqueOrThrow({ where: { lotId: fx.lots[0]!.id } });
    expect(state.leaderBidderId).toBe(w!.bidderId);
    const expected = !r ? 10_000n : r.maxMinor === w!.maxMinor ? r.maxMinor : DEFAULT_SCHEDULE.nextAbove(r.maxMinor) < w!.maxMinor ? DEFAULT_SCHEDULE.nextAbove(r.maxMinor) : w!.maxMinor;
    expect(state.currentPriceMinor).toBe(expected);
    expect(instr.filter((i) => i.status === "ACTIVE").map((i) => i.bidderId)).toEqual([w!.bidderId]);
    await recordCommands(fx.auctionId);
    expect(await checkInvariants(app, fx.auctionId)).toEqual([]);
  });

  it("one bidder on 20 lots at once cannot exceed the aggregate limit", { timeout: 180_000 }, async () => {
    const fx = await sandbox(20);
    const [x] = await makeBidders(app, fx.auctionId, fx.houseId, 1, { tag: "agg", limitMinor: 100_000n });
    const { tally } = await fire("1 bidder, 20 lots, aggregate limit 4×", fx.lots.map((_, i) => () => svc.setMaxBid(ref(fx, i), x!, { maxAmountMinor: "25000", currency: "ILS", idempotencyKey: key("agg") }, null)) as (() => Promise<CommandResult<unknown>>)[]);
    expect(tally.failed).toEqual({});
    expect(tally.accepted).toBe(4);
    expect(tally.rejected).toEqual({ BIDDING_LIMIT_EXCEEDED: 16 });
    await recordCommands(fx.auctionId);
    expect(await checkInvariants(app, fx.auctionId)).toEqual([]);
  });

  it("25 simultaneous duplicates of one command produce one bid and one committed result", { timeout: 60_000 }, async () => {
    const fx = await sandbox(1);
    const [x] = await makeBidders(app, fx.auctionId, fx.houseId, 1, { tag: "dup" });
    const k = key("dup");
    const { tally, results } = await fire("25 identical duplicates", Array.from({ length: 25 }, (_, i) => () => (i % 2 ? svc : svc2).placeBid(ref(fx), x!, { amountMinor: "10000", currency: "ILS", idempotencyKey: k }, null)) as (() => Promise<CommandResult<unknown>>)[]);
    expect(tally.failed).toEqual({});
    expect(new Set(results.map((r) => r!.commandId)).size).toBe(1);
    expect(results.filter((r) => !r!.replayed)).toHaveLength(1);
    expect(await prisma.bid.count({ where: { lotId: fx.lots[0]!.id } })).toBe(1);
    expect(await prisma.auctionCommand.count({ where: { auctionId: fx.auctionId, idempotencyKey: k } })).toBe(1);
    await recordCommands(fx.auctionId);
  });

  it("closing a lot while 60 bidders are bidding: nothing is accepted after the authoritative close", { timeout: 180_000 }, async () => {
    const fx = await sandbox(1);
    const ids = await makeBidders(app, fx.auctionId, fx.houseId, 60, { tag: "cls" });
    const closeKey = key("close");
    const jobs: (() => Promise<CommandResult<unknown>>)[] = ids.map((id) => bidder(svc, ref(fx), id, 5) as () => Promise<CommandResult<unknown>>);
    jobs.splice(30, 0, async () => {
      await new Promise((r) => setTimeout(r, 400));
      return svc2.lotCommand(ref(fx), operator, "CLOSE", { key: closeKey, reason: null }, null);
    });
    const { tally } = await fire("60 bidders + CLOSE mid-stream", jobs);
    expect(tally.failed).toEqual({});
    const close = await prisma.auctionCommand.findFirstOrThrow({ where: { auctionId: fx.auctionId, idempotencyKey: closeKey } });
    expect(close.status).toBe("ACCEPTED");
    const late = await prisma.auctionCommand.count({ where: { lotId: fx.lots[0]!.id, commandType: "PLACE_BID", status: "ACCEPTED", completedAt: { gt: close.completedAt! } } });
    expect(late).toBe(0);
    await recordCommands(fx.auctionId);
    expect(await checkInvariants(app, fx.auctionId)).toEqual([]);
    const state = await prisma.lotBiddingState.findUniqueOrThrow({ where: { lotId: fx.lots[0]!.id } });
    if (state.leaderBidderId) expect(await prisma.auctionAward.count({ where: { lotId: fx.lots[0]!.id } })).toBe(1);
  });

  it("pausing the auction while bidders are bidding: no bid commits after the pause", { timeout: 180_000 }, async () => {
    const fx = await sandbox(3);
    const ids = await makeBidders(app, fx.auctionId, fx.houseId, 60, { tag: "pse" });
    const pauseKey = key("pause");
    // Bidders go through instance 1; the operator's PAUSE through instance 2 (its own command
    // gate), so the two genuinely race at the database lock.
    const jobs: (() => Promise<CommandResult<unknown>>)[] = ids.map((id, i) => bidder(svc, ref(fx, i % 3), id, 5) as () => Promise<CommandResult<unknown>>);
    jobs.splice(20, 0, async () => {
      await new Promise((r) => setTimeout(r, 150));
      return svc2.auctionCommand({ houseId: fx.houseId, auctionId: fx.auctionId }, operator, "PAUSE", pauseKey, null, null);
    });
    const { tally } = await fire("60 bidders on 3 lots + auction PAUSE mid-stream", jobs);
    expect(tally.failed).toEqual({});
    const pause = await prisma.auctionCommand.findFirstOrThrow({ where: { auctionId: fx.auctionId, idempotencyKey: pauseKey } });
    expect(pause.status).toBe("ACCEPTED");
    expect(await prisma.auctionCommand.count({ where: { auctionId: fx.auctionId, commandType: "PLACE_BID", status: "ACCEPTED", completedAt: { gt: pause.completedAt! } } })).toBe(0);
    const after = await svc.placeBid(ref(fx), ids[0]!, { amountMinor: "999999000", currency: "ILS", idempotencyKey: key("ap") }, null);
    expect(after.code).toBe("AUCTION_PAUSED");
    await recordCommands(fx.auctionId);
    expect(await checkInvariants(app, fx.auctionId)).toEqual([]);
  });

  it("suspending a bidder during competition: none of its bids (or automatic bids) commit after the suspension", { timeout: 180_000 }, async () => {
    const fx = await sandbox(1);
    const ids = await makeBidders(app, fx.auctionId, fx.houseId, 40, { tag: "sus" });
    const victim = ids[0]!;
    await svc.setMaxBid(ref(fx), victim, { maxAmountMinor: "400000", currency: "ILS", idempotencyKey: key("v") }, null);
    let suspendedAt: Date | null = null;
    const jobs: (() => Promise<CommandResult<unknown>>)[] = ids.slice(1).map((id) => bidder(svc, ref(fx), id, 4) as () => Promise<CommandResult<unknown>>);
    jobs.splice(15, 0, async () => {
      await new Promise((r) => setTimeout(r, 150));
      // Same primitive as ParticipationService.decide: the exclusive bidder lock orders the
      // suspension with every in-flight command that evaluates this bidder.
      suspendedAt = await prisma.$transaction(async (tx) => {
        await lockBidderExclusive(tx, victim);
        await tx.bidderRegistration.update({ where: { auctionId_userId: { auctionId: fx.auctionId, userId: victim } }, data: { status: "SUSPENDED" } });
        return (await tx.$queryRaw<{ t: Date }[]>`SELECT clock_timestamp() AS t`)[0]!.t;
      });
      return { commandId: "-", status: "ACCEPTED", code: null, httpStatus: 200, response: null, replayed: false } as CommandResult<unknown>;
    });
    const { tally } = await fire("40 bidders vs a maximum whose owner is suspended mid-stream", jobs);
    expect(tally.failed).toEqual({});
    const victimBidsAfter = await prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM bid b JOIN auction_command c ON c.id = b.command_id WHERE b.lot_id = ${fx.lots[0]!.id}::uuid AND b.bidder_id = ${victim}::uuid AND c.completed_at > ${suspendedAt!}`;
    expect(victimBidsAfter[0]!.n).toBe(0n);
    const again = await svc.placeBid(ref(fx), victim, { amountMinor: "999999000", currency: "ILS", idempotencyKey: key("va") }, null);
    expect(again.code).toBe("BIDDER_SUSPENDED");
    await recordCommands(fx.auctionId);
    expect(await checkInvariants(app, fx.auctionId)).toEqual([]);
  });
});
