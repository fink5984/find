/**
 * FIND auction-engine simulator and benchmark (package 03). Developer tool — never for real sales.
 *
 * Safety:
 *  - runs ONLY against SIM_DATABASE_URL or TEST_DATABASE_URL, whose database name must contain
 *    "sim" or "test" and which must differ from DATABASE_URL;
 *  - creates only DRAFT "sim-" houses and SANDBOX auctions (never public: DB CHECK + visibility);
 *  - all users are fictional "@sim.example" accounts without passwords.
 *
 * Usage (after `pnpm --filter @find/api build`):
 *   pnpm sim setup --lots 3 --bidders 10 [--format TIMED|LIVE] [--advance IMMEDIATE|AT_OPEN] [--limit 500000]
 *   pnpm sim op START|PAUSE|RESUME|COMPLETE|CANCEL|ENABLE_PRE_BIDDING
 *   pnpm sim op OPEN|PAUSE|RESUME|BEGIN_CLOSING|CLOSE|PASS|WITHDRAW|REOPEN --lot 1
 *   pnpm sim bid --lot 1 --bidder 0 --amount 12500 [--key K]
 *   pnpm sim max --lot 1 --bidder 1 --amount 50000 [--key K]
 *   pnpm sim state | verify | replay
 *   pnpm sim scenario proxy-war|absentee|duplicates|close-race|pause-race|lost-response|worker-crash|all
 *   pnpm sim bench --bidders 200 --lots 10 --commands 5000 --concurrency 32 [--processes 2]
 *   pnpm sim cleanup
 * Commands other than setup/bench/cleanup act on the last auction created by `setup`
 * (.local/sim/current.json) unless --auction <id> is given.
 */
import "reflect-metadata";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NestFactory } from "@nestjs/core";
import { databaseNameFromUrl } from "@find/db";
import { AppModule } from "../app.module.js";
import { JsonLogger } from "../common/logger.js";
import { loadConfig } from "../config/app-config.js";
import { PrismaService } from "../database/prisma.service.js";
import type { CommandResult } from "../modules/auction-engine/application/command-processor.js";
import { AuctionEngineService, type LotRef } from "../modules/auction-engine/application/engine.service.js";
import { verifyInvariants } from "../modules/auction-engine/application/invariants.js";
import { EngineMetrics } from "../modules/auction-engine/application/metrics.js";
import { EngineQueries } from "../modules/auction-engine/application/queries.service.js";
import { RulesService } from "../modules/auction-engine/application/rules.service.js";
import { OutboxDispatcher } from "../modules/auction-engine/events/outbox.dispatcher.js";
import { uuidv7 } from "../modules/auction-engine/infrastructure/ids.js";

const STATE_DIR = path.resolve(import.meta.dirname, "../../../../.local/sim");

interface SimState {
  houseId: string;
  auctionId: string;
  operatorId: string;
  lots: { id: string; lotNumber: string }[];
  bidders: string[];
}

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
const num = (name: string, fallback: number) => Number(arg(name, String(fallback)));

function targetUrl(): string {
  const url = process.env.SIM_DATABASE_URL ?? process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("Set SIM_DATABASE_URL or TEST_DATABASE_URL (a dedicated simulation/test database).");
  const name = databaseNameFromUrl(url) ?? "";
  if (!/sim|test/.test(name)) throw new Error(`Refusing to simulate on database "${name}": its name must contain "sim" or "test".`);
  if (process.env.DATABASE_URL && url === process.env.DATABASE_URL) throw new Error("The simulation database must differ from DATABASE_URL.");
  return url;
}

async function boot(overrides: Record<string, string> = {}) {
  const url = targetUrl();
  const config = loadConfig({ ...process.env, NODE_ENV: "test", DATABASE_URL: url, LOG_LEVEL: process.env.SIM_LOG_LEVEL ?? "error", RATE_LIMIT_ENABLED: "false", JOBS_ENABLED: "false", MAIL_TRANSPORT: "capture", STORAGE_DRIVER: "local", ENGINE_REALTIME_ENABLED: "false", ENGINE_OUTBOX_ENABLED: "false", ...overrides });
  const app = await NestFactory.createApplicationContext(AppModule.register(config, new JsonLogger(config.logLevel)), { logger: false });
  return {
    app,
    prisma: app.get(PrismaService).client,
    engine: app.get(AuctionEngineService),
    queries: app.get(EngineQueries),
    rules: app.get(RulesService),
    outbox: app.get(OutboxDispatcher),
    metrics: app.get(EngineMetrics),
    config,
  };
}
type Ctx = Awaited<ReturnType<typeof boot>>;

const key = () => `sim-${randomUUID()}`;
/** CLI output goes to stdout (the program's result), not through the logger. */
const print = (v: unknown) => void process.stdout.write(`${JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2)}
`);

function loadState(): SimState {
  const id = arg("auction");
  const file = id ? path.join(STATE_DIR, `${id}.json`) : path.join(STATE_DIR, "current.json");
  if (!existsSync(file)) throw new Error("No simulation found. Run `sim setup` first (or pass --auction).");
  return JSON.parse(readFileSync(file, "utf8")) as SimState;
}

function saveState(s: SimState): void {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(path.join(STATE_DIR, `${s.auctionId}.json`), JSON.stringify(s, null, 2));
  writeFileSync(path.join(STATE_DIR, "current.json"), JSON.stringify(s, null, 2));
}

const lotRef = (s: SimState, lotNumber: string): LotRef => {
  const l = s.lots.find((x) => x.lotNumber === lotNumber);
  if (!l) throw new Error(`Unknown lot ${lotNumber}`);
  return { houseId: s.houseId, auctionId: s.auctionId, lotId: l.id };
};

/** Creates an isolated sandbox auction with approved fictional bidders. */
async function setup(ctx: Ctx, opts: { lots: number; bidders: number; format: "LIVE" | "TIMED"; limit: bigint | null; advance: "IMMEDIATE" | "AT_OPEN"; start: boolean }): Promise<SimState> {
  const { prisma } = ctx;
  const tag = randomUUID().slice(0, 8);
  const house = await prisma.auctionHouse.create({ data: { id: uuidv7(), slug: `sim-${tag}`, name: `Simulation house ${tag}`, timezone: "Asia/Jerusalem", publicationStatus: "DRAFT" }, select: { id: true } });
  const operatorId = randomUUID();
  await prisma.user.create({ data: { id: operatorId, email: `operator-${tag}@sim.example`, name: "Simulation operator", emailVerified: true } });
  await prisma.houseMembership.create({ data: { houseId: house.id, userId: operatorId, role: "OWNER" } });
  const auction = await prisma.auction.create({
    data: { id: uuidv7(), houseId: house.id, slug: `sim-sale-${tag}`, title: "Simulation sale (not public)", format: opts.format, currency: "ILS", timezone: "Asia/Jerusalem", startsAt: new Date(), endsAt: opts.format === "TIMED" ? new Date(Date.now() + 86_400_000) : null, isSandbox: true },
    select: { id: true },
  });
  const lots: SimState["lots"] = [];
  for (let i = 1; i <= opts.lots; i++) {
    const id = uuidv7();
    await prisma.lot.create({ data: { id, houseId: house.id, auctionId: auction.id, lotNumber: String(i), sortOrder: i * 10, title: `Simulation lot ${i}`, startingPriceMinor: 10_000n, reservePriceMinor: i % 4 === 0 ? 60_000n : null, publicationStatus: "PUBLISHED" } });
    lots.push({ id, lotNumber: String(i) });
  }
  const bidders = Array.from({ length: opts.bidders }, () => randomUUID());
  await prisma.user.createMany({ data: bidders.map((id, i) => ({ id, email: `bidder-${i}-${tag}@sim.example`, name: `Simulated bidder ${i}`, emailVerified: true })) });
  await prisma.bidderRegistration.createMany({ data: bidders.map((userId) => ({ id: uuidv7(), houseId: house.id, auctionId: auction.id, userId, status: "APPROVED", biddingLimitMinor: opts.limit })) });
  const state: SimState = { houseId: house.id, auctionId: auction.id, operatorId, lots, bidders };
  const aref = { houseId: house.id, auctionId: auction.id };
  if (opts.advance === "AT_OPEN") {
    const actor = { userId: operatorId, email: "", name: "", emailVerified: true, platformRole: "USER" as const, sessionId: "sim" , twoFactorEnabled: false};
    await ctx.rules.putRules({ id: house.id, slug: `sim-${tag}`, name: "", status: "ACTIVE", role: "OWNER", membershipId: "" }, actor, auction.id, { advanceResolution: "AT_OPEN", reason: "simulation" }, null);
  }
  if (opts.start) {
    await ctx.engine.auctionCommand(aref, operatorId, "START", key(), null, null);
    if (opts.format === "TIMED") for (const l of lots) await ctx.engine.lotCommand({ ...aref, lotId: l.id }, operatorId, "OPEN", { key: key(), reason: null }, null);
  }
  saveState(state);
  return state;
}

/** Rebuilds every lot's price/leader/status/bid count by replaying its committed events. */
async function replay(ctx: Ctx, s: SimState): Promise<string[]> {
  const problems: string[] = [];
  for (const l of s.lots) {
    const events = await ctx.prisma.auctionEvent.findMany({ where: { lotId: l.id }, orderBy: { sequence: "asc" }, select: { sequence: true, eventType: true, publicPayload: true, privatePayload: true } });
    let price: string | null = null;
    let leader: string | null = null;
    let status = "QUEUED";
    let bids = 0;
    let expected = 1n;
    for (const e of events) {
      if (e.sequence !== expected) problems.push(`lot ${l.lotNumber}: sequence gap at ${e.sequence}`);
      expected = e.sequence + 1n;
      const lot = (e.publicPayload as { lot?: { status: string; currentPrice: { amountMinor: string } | null; bidCount: number } } | null)?.lot;
      const priv = e.privatePayload as { bidderId?: string; leaderBidderId?: string | null };
      if (e.eventType === "BidAccepted" || e.eventType === "AutomaticBidAccepted") {
        bids++;
        leader = priv.bidderId ?? null;
      }
      if (e.eventType === "LeadingBidderChanged" || e.eventType === "AdministrativeCorrectionRecorded") leader = priv.leaderBidderId !== undefined ? priv.leaderBidderId : leader;
      if (lot) {
        price = lot.currentPrice?.amountMinor ?? null;
        status = lot.status;
        bids = lot.bidCount;
      }
    }
    const st = await ctx.prisma.lotBiddingState.findUnique({ where: { lotId: l.id }, select: { currentPriceMinor: true, leaderBidderId: true, bidCount: true, sequence: true, lot: { select: { status: true } } } });
    if (!st) continue;
    const actual = { price: st.currentPriceMinor?.toString() ?? null, leader: st.leaderBidderId, status: st.lot.status, bids: st.bidCount, sequence: st.sequence };
    const rebuilt = { price, leader, status, bids, sequence: expected - 1n };
    if (JSON.stringify(actual, (_k, x) => (typeof x === "bigint" ? x.toString() : x)) !== JSON.stringify(rebuilt, (_k, x) => (typeof x === "bigint" ? x.toString() : x))) problems.push(`lot ${l.lotNumber}: replay ${JSON.stringify(rebuilt, (_k, x) => (typeof x === "bigint" ? x.toString() : x))} != state ${JSON.stringify(actual, (_k, x) => (typeof x === "bigint" ? x.toString() : x))}`);
  }
  return problems;
}

async function drainOutbox(ctx: Ctx): Promise<number> {
  let total = 0;
  for (let n = await ctx.outbox.dispatchOnce(); n > 0; n = await ctx.outbox.dispatchOnce()) total += n;
  return total;
}

/* ------------------------------------------------------------------ */
/* Scenarios                                                           */
/* ------------------------------------------------------------------ */

type Scenario = (ctx: Ctx) => Promise<Record<string, unknown>>;

const tallyOf = (results: (CommandResult<unknown> | Error)[]) => {
  const t: Record<string, number> = {};
  for (const r of results) {
    const k = r instanceof Error ? `FAILED:${(r as { code?: string }).code ?? r.name}` : r.status === "ACCEPTED" ? "ACCEPTED" : `REJECTED:${r.code}`;
    t[k] = (t[k] ?? 0) + 1;
  }
  return t;
};
const settle = (ps: Promise<CommandResult<unknown>>[]) => Promise.all(ps.map((p) => p.catch((e: Error) => e)));

const SCENARIOS: Record<string, Scenario> = {
  "proxy-war": async (ctx) => {
    const s = await setup(ctx, { lots: 1, bidders: 30, format: "TIMED", limit: null, advance: "IMMEDIATE", start: true });
    const ref = lotRef(s, "1");
    const results = await settle(s.bidders.map((b, i) => ctx.engine.setMaxBid(ref, b, { maxAmountMinor: String(20_000 + ((i * 7919) % 30) * 2_500), currency: "ILS", idempotencyKey: key() }, null)));
    const snap = await ctx.queries.lotSnapshot(ctx.prisma, s.auctionId, ref.lotId);
    return { auctionId: s.auctionId, commands: tallyOf(results), price: snap.currentPrice, bids: snap.bidCount, invariants: await verifyInvariants(ctx.prisma, s.auctionId), replay: await replay(ctx, s) };
  },
  absentee: async (ctx) => {
    const s = await setup(ctx, { lots: 2, bidders: 10, format: "LIVE", limit: null, advance: "AT_OPEN", start: false });
    const aref = { houseId: s.houseId, auctionId: s.auctionId };
    await ctx.engine.auctionCommand(aref, s.operatorId, "ENABLE_PRE_BIDDING", key(), null, null);
    const ref = lotRef(s, "1");
    const advance = await settle(s.bidders.map((b, i) => (i % 2 ? ctx.engine.placeBid(ref, b, { amountMinor: String(10_000 + i * 2_500), currency: "ILS", idempotencyKey: key() }, null) : ctx.engine.setMaxBid(ref, b, { maxAmountMinor: String(20_000 + i * 2_500), currency: "ILS", idempotencyKey: key() }, null))));
    const beforeOpen = await ctx.queries.lotSnapshot(ctx.prisma, s.auctionId, ref.lotId);
    await ctx.engine.auctionCommand(aref, s.operatorId, "START", key(), null, null);
    const open = await ctx.engine.lotCommand(ref, s.operatorId, "OPEN", { key: key(), reason: null }, null);
    const again = await ctx.engine.lotCommand(ref, s.operatorId, "OPEN", { key: key(), reason: null }, null);
    const after = await ctx.queries.lotSnapshot(ctx.prisma, s.auctionId, ref.lotId);
    return { auctionId: s.auctionId, advanceCommands: tallyOf(advance), priceBeforeOpen: beforeOpen.currentPrice, openOutcome: open.status, secondOpen: again.code, priceAfterOpen: after.currentPrice, invariants: await verifyInvariants(ctx.prisma, s.auctionId), replay: await replay(ctx, s) };
  },
  duplicates: async (ctx) => {
    const s = await setup(ctx, { lots: 1, bidders: 1, format: "TIMED", limit: null, advance: "IMMEDIATE", start: true });
    const k = key();
    const results = await settle(Array.from({ length: 40 }, () => ctx.engine.placeBid(lotRef(s, "1"), s.bidders[0]!, { amountMinor: "10000", currency: "ILS", idempotencyKey: k }, null)));
    const conflict = await ctx.engine.placeBid(lotRef(s, "1"), s.bidders[0]!, { amountMinor: "12500", currency: "ILS", idempotencyKey: k }, null).catch((e: { code?: string }) => e.code);
    return { auctionId: s.auctionId, submitted: 40, distinctCommandIds: new Set(results.map((r) => (r instanceof Error ? "error" : r.commandId))).size, bidsStored: await ctx.prisma.bid.count({ where: { auctionId: s.auctionId } }), sameKeyDifferentAmount: conflict };
  },
  "close-race": async (ctx) => {
    const s = await setup(ctx, { lots: 1, bidders: 50, format: "TIMED", limit: null, advance: "IMMEDIATE", start: true });
    const ref = lotRef(s, "1");
    const jobs = s.bidders.map(async (b) => {
      const snap = await ctx.queries.lotSnapshot(ctx.prisma, s.auctionId, ref.lotId);
      return ctx.engine.placeBid(ref, b, { amountMinor: snap.nextMinimumBid?.amountMinor ?? "10000", currency: "ILS", idempotencyKey: key() }, null);
    });
    const close = (async () => {
      await new Promise((r) => setTimeout(r, 250));
      return ctx.engine.lotCommand(ref, s.operatorId, "CLOSE", { key: key(), reason: null }, null);
    })();
    const results = await settle([...jobs, close]);
    return { auctionId: s.auctionId, commands: tallyOf(results), awards: await ctx.prisma.auctionAward.count({ where: { lotId: ref.lotId } }), invariants: await verifyInvariants(ctx.prisma, s.auctionId) };
  },
  "pause-race": async (ctx) => {
    const s = await setup(ctx, { lots: 3, bidders: 60, format: "TIMED", limit: null, advance: "IMMEDIATE", start: true });
    const jobs = s.bidders.map(async (b, i) => {
      const ref = lotRef(s, String((i % 3) + 1));
      const snap = await ctx.queries.lotSnapshot(ctx.prisma, s.auctionId, ref.lotId);
      return ctx.engine.placeBid(ref, b, { amountMinor: snap.nextMinimumBid?.amountMinor ?? "10000", currency: "ILS", idempotencyKey: key() }, null);
    });
    const pause = (async () => {
      await new Promise((r) => setTimeout(r, 250));
      return ctx.engine.auctionCommand({ houseId: s.houseId, auctionId: s.auctionId }, s.operatorId, "PAUSE", key(), null, null);
    })();
    const results = await settle([...jobs, pause]);
    return { auctionId: s.auctionId, commands: tallyOf(results), invariants: await verifyInvariants(ctx.prisma, s.auctionId) };
  },
  "lost-response": async (ctx) => {
    const s = await setup(ctx, { lots: 1, bidders: 1, format: "TIMED", limit: null, advance: "IMMEDIATE", start: true });
    const k = key();
    // The client gives up after 1 ms (connection failure); the server still commits.
    const lost = await Promise.race([ctx.engine.placeBid(lotRef(s, "1"), s.bidders[0]!, { amountMinor: "10000", currency: "ILS", idempotencyKey: k }, null), new Promise<"client timeout">((r) => setTimeout(() => r("client timeout"), 1))]);
    await new Promise((r) => setTimeout(r, 200));
    const recovered = await ctx.engine.lookupCommand(s.auctionId, s.bidders[0]!, k);
    const retry = await ctx.engine.placeBid(lotRef(s, "1"), s.bidders[0]!, { amountMinor: "10000", currency: "ILS", idempotencyKey: k }, null);
    return { auctionId: s.auctionId, clientSaw: lost === "client timeout" ? "timeout" : "response", recoveredOutcome: recovered?.outcome ?? null, retryReplayed: retry.replayed, bidsStored: await ctx.prisma.bid.count({ where: { auctionId: s.auctionId } }) };
  },
  "worker-crash": async (ctx) => {
    const s = await setup(ctx, { lots: 1, bidders: 5, format: "TIMED", limit: null, advance: "IMMEDIATE", start: true });
    await drainOutbox(ctx);
    for (const b of s.bidders) await ctx.engine.setMaxBid(lotRef(s, "1"), b, { maxAmountMinor: String(20_000 + s.bidders.indexOf(b) * 5_000), currency: "ILS", idempotencyKey: key() }, null);
    const claimed = await ctx.outbox.claim(10_000, "crashed-worker"); // crash: never acknowledged
    const blocked = await ctx.outbox.dispatchOnce(); // leased → nothing for a healthy worker
    await ctx.prisma.$executeRaw`UPDATE outbox_message SET locked_until = now() - interval '1 second' WHERE locked_by = 'crashed-worker'`; // lease expiry
    const delivered = await drainOutbox(ctx);
    const pending = await ctx.prisma.outboxMessage.count({ where: { auctionId: s.auctionId, status: { not: "DELIVERED" } } });
    return { auctionId: s.auctionId, claimedByCrashedWorker: claimed.length, deliveredWhileLeased: blocked, redeliveredAfterLeaseExpiry: delivered, undelivered: pending };
  },
};

/* ------------------------------------------------------------------ */
/* Benchmark                                                           */
/* ------------------------------------------------------------------ */

interface BenchResult {
  process: number;
  submitted: number;
  latencies: number[];
  outcomes: Record<string, number>;
  wallMs: number;
  cpu: NodeJS.CpuUsage;
  rssMb: number;
  metrics: ReturnType<EngineMetrics["snapshot"]>;
}

async function benchWorker(ctx: Ctx, s: SimState, commands: number, concurrency: number, processIndex: number): Promise<BenchResult> {
  const latencies: number[] = [];
  const outcomes: Record<string, number> = {};
  let next = 0;
  const cpu0 = process.cpuUsage();
  const t0 = performance.now();
  const worker = async () => {
    while (next < commands) {
      next++;
      const lot = s.lots[Math.floor(Math.random() * s.lots.length)]!;
      const bidder = s.bidders[Math.floor(Math.random() * s.bidders.length)]!;
      const ref = { houseId: s.houseId, auctionId: s.auctionId, lotId: lot.id };
      const snap = await ctx.queries.lotSnapshot(ctx.prisma, s.auctionId, lot.id);
      const min = BigInt(snap.nextMinimumBid?.amountMinor ?? snap.openingBid.amountMinor);
      const started = performance.now();
      try {
        const r = Math.random() < 0.7 ? await ctx.engine.placeBid(ref, bidder, { amountMinor: min.toString(), currency: "ILS", idempotencyKey: key() }, null) : await ctx.engine.setMaxBid(ref, bidder, { maxAmountMinor: (min + 2_500n * BigInt(Math.floor(Math.random() * 8))).toString(), currency: "ILS", idempotencyKey: key() }, null);
        const k = r.status === "ACCEPTED" ? "ACCEPTED" : `REJECTED:${r.code}`;
        outcomes[k] = (outcomes[k] ?? 0) + 1;
      } catch (e) {
        const k = `FAILED:${(e as { code?: string }).code ?? (e as Error).name}`;
        outcomes[k] = (outcomes[k] ?? 0) + 1;
      }
      latencies.push(performance.now() - started);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return { process: processIndex, submitted: latencies.length, latencies, outcomes, wallMs: performance.now() - t0, cpu: process.cpuUsage(cpu0), rssMb: Math.round(process.memoryUsage().rss / 1e6), metrics: ctx.metrics.snapshot() };
}

function percentile(sorted: number[], p: number): number {
  return sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]! * 10) / 10 : 0;
}

async function bench(): Promise<void> {
  const bidders = num("bidders", 200);
  const lots = num("lots", 10);
  const commands = num("commands", 4000);
  const concurrency = num("concurrency", 32);
  const processes = num("processes", 1);
  const pool = num("pool", 20);
  const ctx = await boot({ DATABASE_POOL_MAX: String(pool), ENGINE_MAX_CONCURRENT_COMMANDS: String(Math.max(1, pool - 2)), ENGINE_OUTBOX_ENABLED: "true", ENGINE_OUTBOX_INTERVAL_MS: "100" });
  try {
    const s = await setup(ctx, { lots, bidders, format: "TIMED", limit: null, advance: "IMMEDIATE", start: true });
    const perProcess = Math.ceil(commands / processes);
    const t0 = performance.now();
    const results: BenchResult[] = [];
    const children: Promise<BenchResult>[] = [];
    for (let p = 1; p < processes; p++) {
      children.push(
        new Promise<BenchResult>((resolve, reject) => {
          const child = fork(fileURLToPath(import.meta.url), ["bench-worker", "--auction", s.auctionId, "--commands", String(perProcess), "--concurrency", String(concurrency), "--index", String(p), "--pool", String(pool)], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
          child.on("message", (m) => resolve(m as BenchResult));
          child.on("error", reject);
          child.on("exit", (code) => code !== 0 && reject(new Error(`bench worker exited ${code}`)));
        }),
      );
    }
    results.push(await benchWorker(ctx, s, perProcess, concurrency, 0));
    results.push(...(await Promise.all(children)));
    const wallMs = performance.now() - t0;
    // Let the in-process dispatcher drain, then measure outbox dispatch latency from the database.
    await drainOutbox(ctx);
    const lag = await ctx.prisma.$queryRaw<{ p50: number; p95: number; p99: number; n: bigint }[]>`
      SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY ms) AS p50, percentile_cont(0.95) WITHIN GROUP (ORDER BY ms) AS p95, percentile_cont(0.99) WITHIN GROUP (ORDER BY ms) AS p99, count(*) AS n
        FROM (SELECT extract(epoch FROM (delivered_at - created_at)) * 1000 AS ms FROM outbox_message WHERE auction_id = ${s.auctionId}::uuid AND delivered_at IS NOT NULL) x`;
    const all = results.flatMap((r) => r.latencies).sort((a, b) => a - b);
    const outcomes: Record<string, number> = {};
    for (const r of results) for (const [k, v] of Object.entries(r.outcomes)) outcomes[k] = (outcomes[k] ?? 0) + v;
    const accepted = outcomes.ACCEPTED ?? 0;
    const failed = Object.entries(outcomes).filter(([k]) => k.startsWith("FAILED")).reduce((a, [, v]) => a + v, 0);
    const pgVersion = (await ctx.prisma.$queryRaw<{ v: string }[]>`SELECT version() AS v`)[0]!.v;
    const report = {
      at: new Date().toISOString(),
      environment: { cpu: os.cpus()[0]?.model, cores: os.cpus().length, memoryGb: Math.round(os.totalmem() / 1e9), platform: `${os.platform()} ${os.release()}`, node: process.version, database: `${pgVersion.split(",")[0]} on ${new URL(targetUrl()).hostname} (same machine, loopback)` },
      config: { bidders, lots, commands, concurrencyPerProcess: concurrency, processes, poolPerProcess: pool, mix: "70% direct bid at next minimum, 30% maximum bid (next minimum + 0..7 increments)" },
      results: {
        submitted: all.length,
        accepted,
        businessRejections: Object.fromEntries(Object.entries(outcomes).filter(([k]) => k.startsWith("REJECTED"))),
        failures: failed,
        wallSeconds: Math.round(wallMs) / 1000,
        commandsPerSecond: Math.round((all.length / wallMs) * 1000),
        acceptedPerSecond: Math.round((accepted / wallMs) * 1000),
        latencyMs: { p50: percentile(all, 50), p95: percentile(all, 95), p99: percentile(all, 99), max: percentile(all, 100) },
        transactionMs: results[0]!.metrics.transactionMs,
        lockWaitMs: results[0]!.metrics.lockWaitMs,
        retries: results.reduce((a, r) => a + r.metrics.retries, 0),
        outboxDispatchLagMs: { p50: Math.round(lag[0]!.p50 ?? 0), p95: Math.round(lag[0]!.p95 ?? 0), p99: Math.round(lag[0]!.p99 ?? 0), delivered: Number(lag[0]!.n) },
        cpuSecondsPerProcess: results.map((r) => Math.round((r.cpu.user + r.cpu.system) / 1e4) / 100),
        rssMbPerProcess: results.map((r) => r.rssMb),
      },
      invariants: await verifyInvariants(ctx.prisma, s.auctionId),
    };
    mkdirSync(STATE_DIR, { recursive: true });
    writeFileSync(arg("out") ?? path.join(STATE_DIR, `bench-${Date.now()}.json`), JSON.stringify(report, null, 2));
    print(report);
  } finally {
    await ctx.app.close();
  }
}

async function cleanup(ctx: Ctx): Promise<void> {
  const houses = (await ctx.prisma.auctionHouse.findMany({ where: { slug: { startsWith: "sim-" } }, select: { id: true } })).map((h) => h.id);
  if (!houses.length) return print({ removed: 0 });
  await ctx.prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL find.maintenance_purge = 'on'");
      for (const t of ["outbox_message", "auction_award", "lot_bidding_state", "bid", "administrative_correction", "proxy_instruction_history", "proxy_instruction", "auction_event", "bidder_exposure", "auction_execution", "auction_rule_version", "bid_increment_band", "bid_increment_schedule", "auction_command", "bidder_registration_event", "bidder_registration", "lot", "auction", "house_membership"]) {
        await tx.$executeRawUnsafe(`DELETE FROM "${t}" WHERE house_id = ANY($1::uuid[])`, houses);
      }
      await tx.$executeRawUnsafe(`DELETE FROM app_user WHERE email LIKE '%@sim.example'`);
      await tx.$executeRawUnsafe(`DELETE FROM auction_house WHERE id = ANY($1::uuid[])`, houses);
    },
    { timeout: 300_000 },
  );
  print({ removedHouses: houses.length });
}

async function main(): Promise<void> {
  const cmd = process.argv[2];
  if (cmd === "bench") return bench();
  if (cmd === "bench-worker") {
    const ctx = await boot({ DATABASE_POOL_MAX: arg("pool", "20")!, ENGINE_MAX_CONCURRENT_COMMANDS: String(Math.max(1, num("pool", 20) - 2)) });
    const s = JSON.parse(readFileSync(path.join(STATE_DIR, `${arg("auction")}.json`), "utf8")) as SimState;
    const r = await benchWorker(ctx, s, num("commands", 1000), num("concurrency", 32), num("index", 1));
    process.send?.(r);
    await ctx.app.close();
    return;
  }
  const ctx = await boot();
  try {
    switch (cmd) {
      case "setup":
        print(await setup(ctx, { lots: num("lots", 3), bidders: num("bidders", 10), format: (arg("format", "TIMED") as "LIVE" | "TIMED") ?? "TIMED", limit: arg("limit") ? BigInt(arg("limit")!) : null, advance: (arg("advance", "IMMEDIATE") as "IMMEDIATE" | "AT_OPEN") ?? "IMMEDIATE", start: process.argv.includes("--no-start") ? false : true }));
        break;
      case "op": {
        const s = loadState();
        const command = process.argv[3]!;
        const lot = arg("lot");
        const r = lot ? await ctx.engine.lotCommand(lotRef(s, lot), s.operatorId, command as never, { key: arg("key") ?? key(), reason: arg("reason") ?? null, sellBelowReserve: process.argv.includes("--below-reserve"), overrideAuthorized: process.argv.includes("--below-reserve") }, null) : await ctx.engine.auctionCommand({ houseId: s.houseId, auctionId: s.auctionId }, s.operatorId, command as never, arg("key") ?? key(), arg("reason") ?? null, null);
        print({ status: r.status, code: r.code, replayed: r.replayed, response: r.response });
        break;
      }
      case "bid":
      case "max": {
        const s = loadState();
        const ref = lotRef(s, arg("lot", "1")!);
        const bidder = s.bidders[num("bidder", 0)]!;
        const r = cmd === "bid" ? await ctx.engine.placeBid(ref, bidder, { amountMinor: arg("amount")!, currency: "ILS", idempotencyKey: arg("key") ?? key() }, null) : await ctx.engine.setMaxBid(ref, bidder, { maxAmountMinor: arg("amount")!, currency: "ILS", idempotencyKey: arg("key") ?? key() }, null);
        print({ status: r.status, code: r.code, replayed: r.replayed, lot: (r.response as { lot: unknown }).lot, you: (r.response as { you: unknown }).you });
        break;
      }
      case "state": {
        const s = loadState();
        const info = await ctx.queries.execInfo(ctx.prisma, s.auctionId);
        const rows = await ctx.queries.lotRows(ctx.prisma, s.auctionId, { publishedOnly: false });
        print({ runState: info.runState, lots: await ctx.engine.manageLots(ctx.prisma, s.auctionId, rows, info, true) });
        break;
      }
      case "verify": {
        const s = loadState();
        const problems = [...(await verifyInvariants(ctx.prisma, s.auctionId)), ...(await replay(ctx, s))];
        print({ auctionId: s.auctionId, ok: problems.length === 0, problems });
        if (problems.length) process.exitCode = 1;
        break;
      }
      case "replay": {
        const s = loadState();
        const problems = await replay(ctx, s);
        print({ auctionId: s.auctionId, replayMatchesState: problems.length === 0, problems, outboxDelivered: await drainOutbox(ctx) });
        break;
      }
      case "scenario": {
        const name = process.argv[3] ?? "all";
        const names = name === "all" ? Object.keys(SCENARIOS) : [name];
        for (const n of names) {
          const scenario = SCENARIOS[n];
          if (!scenario) throw new Error(`Unknown scenario ${n}. Known: ${Object.keys(SCENARIOS).join(", ")}`);
          print({ scenario: n, ...(await scenario(ctx)) });
        }
        break;
      }
      case "cleanup":
        await cleanup(ctx);
        break;
      default:
        process.stdout.write(`${readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0]}
`);
    }
  } finally {
    await ctx.app.close();
  }
}

main().catch((error: unknown) => {
  console.error(JSON.stringify({ level: "error", msg: "simulation_failed", error: error instanceof Error ? error.message : String(error) }));
  process.exit(1);
});
