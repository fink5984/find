/**
 * Full live-auction simulation (package 04). Developer tool — never for real sales.
 *
 * Runs a complete 30-lot live auction through the REAL application services (live studio →
 * Phase 03 engine → PostgreSQL) and verifies after every step that the four interfaces' server
 * views agree (buyer room, clerk studio, auctioneer view, hall display).
 *
 * Safety: only SIM_DATABASE_URL / TEST_DATABASE_URL whose name contains "sim" or "test"; creates a
 * DRAFT "sim-" house, a SANDBOX auction (never public) and "@sim.example" users without passwords.
 * Media: uses the configured provider when LIVEKIT_* are set; otherwise reports "not configured".
 *
 *   pnpm --filter @find/api build && pnpm --filter @find/api live-sim [--lots 30]
 */
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { NestFactory } from "@nestjs/core";
import { databaseNameFromUrl } from "@find/db";
import type { HouseRole } from "@find/contracts";
import { AppModule } from "../app.module.js";
import { JsonLogger } from "../common/logger.js";
import { loadConfig } from "../config/app-config.js";
import { PrismaService } from "../database/prisma.service.js";
import type { Actor, HouseContext } from "../modules/identity/guards.js";
import { AuctionEngineService } from "../modules/auction-engine/application/engine.service.js";
import { verifyInvariants } from "../modules/auction-engine/application/invariants.js";
import { uuidv7 } from "../modules/auction-engine/infrastructure/ids.js";
import { BroadcastService } from "../modules/live/application/broadcast.service.js";
import { LiveCommandService } from "../modules/live/application/live-commands.service.js";
import { LiveQueries } from "../modules/live/application/live-queries.service.js";
import { LiveSessionService } from "../modules/live/application/live-session.service.js";
import { LiveStaffView } from "../modules/live/application/live-staff-view.service.js";

const arg = (n: string, f: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1]! : f;
};

function targetUrl(): string {
  const url = process.env.SIM_DATABASE_URL ?? process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("Set SIM_DATABASE_URL or TEST_DATABASE_URL.");
  const name = databaseNameFromUrl(url) ?? "";
  if (!/sim|test/.test(name)) throw new Error(`Refusing to simulate on database "${name}".`);
  if (process.env.DATABASE_URL && url === process.env.DATABASE_URL) throw new Error("The simulation database must differ from DATABASE_URL.");
  return url;
}

interface Report {
  startedAt: string;
  lots: number;
  steps: number;
  consistencyChecks: number;
  mismatches: string[];
  outcomes: Record<string, number>;
  scenarios: Record<string, string>;
  latencyMs: { commands: number; p50: number; p95: number; p99: number; max: number };
  invariants: string[];
  media: string;
  durationMs: number;
}

async function main(): Promise<void> {
  const url = targetUrl();
  const config = loadConfig({ ...process.env, NODE_ENV: "test", DATABASE_URL: url, LOG_LEVEL: "error", RATE_LIMIT_ENABLED: "false", JOBS_ENABLED: "false", MAIL_TRANSPORT: "capture", STORAGE_DRIVER: "local", ENGINE_REALTIME_ENABLED: "false", ENGINE_OUTBOX_ENABLED: "false" });
  const app = await NestFactory.createApplicationContext(AppModule.register(config, new JsonLogger("error")), { logger: false });
  const prisma = app.get(PrismaService).client;
  const engine = app.get(AuctionEngineService);
  const sessions = app.get(LiveSessionService);
  const commands = app.get(LiveCommandService);
  const queries = app.get(LiveQueries);
  const staffView = app.get(LiveStaffView);
  const broadcast = app.get(BroadcastService);
  const t0 = Date.now();
  const LOTS = Number(arg("lots", "30"));
  const run = Date.now().toString(36);
  const report: Report = { startedAt: new Date().toISOString(), lots: LOTS, steps: 0, consistencyChecks: 0, mismatches: [], outcomes: {}, scenarios: {}, latencyMs: { commands: 0, p50: 0, p95: 0, p99: 0, max: 0 }, invariants: [], media: "", durationMs: 0 };
  const lat: number[] = [];
  let key = 0;
  const k = (tag: string) => `sim-${tag}-${run}-${++key}`;

  /* ---------------- fixtures (fictional) ---------------- */
  const houseSlug = `sim-live-${run}`;
  const house = await prisma.auctionHouse.create({ data: { id: uuidv7(), slug: houseSlug, name: "Simulation Live House", timezone: "Asia/Jerusalem", publicationStatus: "DRAFT" }, select: { id: true } });
  const mkUser = async (tag: string, role?: HouseRole) => {
    const id = randomUUID();
    await prisma.user.create({ data: { id, email: `${tag}.${run}@sim.example`, name: `Sim ${tag}`, emailVerified: true } });
    if (role) await prisma.houseMembership.create({ data: { houseId: house.id, userId: id, role } });
    return id;
  };
  const owner = await mkUser("supervisor", "OWNER");
  const clerk = await mkUser("clerk", "AUCTIONEER");
  const second = await mkUser("operator2", "AUCTIONEER");
  const auctioneer = await mkUser("auctioneer", "AUCTIONEER");
  const phoneRep = await mkUser("phone-rep", "SUPPORT");
  const online = await Promise.all(Array.from({ length: 6 }, (_, i) => mkUser(`online${i}`)));
  const floor = await Promise.all(Array.from({ length: 4 }, (_, i) => mkUser(`floor${i}`)));
  const phone = await Promise.all(Array.from({ length: 2 }, (_, i) => mkUser(`phone${i}`)));
  const ctx = (userId: string, role: HouseRole): { house: HouseContext; actor: Actor } => ({
    house: { id: house.id, slug: houseSlug, name: "Simulation Live House", status: "ACTIVE", role, membershipId: userId },
    actor: { userId, email: `${userId}@sim.example`, name: "sim", emailVerified: true, platformRole: "USER", sessionId: "sim" , twoFactorEnabled: false},
  });

  const auctionId = uuidv7();
  const auctionSlug = `sim-live-sale-${run}`;
  await prisma.auction.create({ data: { id: auctionId, houseId: house.id, slug: auctionSlug, title: "Simulated live sale", format: "LIVE", currency: "ILS", timezone: "Asia/Jerusalem", startsAt: new Date(), isSandbox: true } });
  const lots: { id: string; lotNumber: string }[] = [];
  for (let i = 1; i <= LOTS; i++) {
    const id = uuidv7();
    // Lots 7 and 21 carry reserves (reserve-not-met / met scenarios).
    await prisma.lot.create({ data: { id, houseId: house.id, auctionId, lotNumber: String(i), sortOrder: i * 10, title: `Simulated lot ${i}`, startingPriceMinor: 10_000n, reservePriceMinor: i === 7 ? 10_000_000n : i === 21 ? 20_000n : null, publicationStatus: "PUBLISHED" } });
    lots.push({ id, lotNumber: String(i) });
  }
  for (const u of [...online, ...floor, ...phone]) await prisma.bidderRegistration.create({ data: { houseId: house.id, auctionId, userId: u, status: "APPROVED" } });
  const lotRef = (n: number) => ({ houseId: house.id, auctionId, lotId: lots[n - 1]!.id });

  /* ---------------- advance (absentee) and maximum bids before the sale ---------------- */
  await engine.auctionCommand({ houseId: house.id, auctionId }, owner, "ENABLE_PRE_BIDDING", k("pre"), null, null);
  await engine.setMaxBid(lotRef(2), online[0]!, { maxAmountMinor: "50000", currency: "ILS", idempotencyKey: k("max") }, null);
  await engine.setMaxBid(lotRef(4), online[1]!, { maxAmountMinor: "30000", currency: "ILS", idempotencyKey: k("max") }, null);
  await engine.setMaxBid(lotRef(4), online[2]!, { maxAmountMinor: "25000", currency: "ILS", idempotencyKey: k("max") }, null);
  report.scenarios.advanceBids = "3 absentee maximums placed during pre-bidding";

  /* ---------------- session, preparation, staff, paddles, phones ---------------- */
  const sup = ctx(owner, "OWNER");
  await sessions.insertSession(house.id, auctionId, owner, "SIMULATION", null, { broadcastFailurePolicy: "CONTINUE_WITH_WARNING" }, true);
  let s = (await queries.sessionByAuction(auctionId))!;
  for (const [u, role] of [[auctioneer, "AUCTIONEER"], [clerk, "CLERK"], [second, "SECONDARY_OPERATOR"]] as const) await sessions.assignStaff(s, sup.house, sup.actor, u, role, false);
  for (let i = 0; i < floor.length; i++) await sessions.registerPaddle(s, sup.actor, { bidderUserId: floor[i]!, paddleNumber: String(101 + i), identityVerified: true });
  await sessions.createPhoneAssignments(s, sup.house, sup.actor, { bidderUserId: phone[0]!, staffUserId: phoneRep, lotNumbers: ["1", "6", "10", "20"] });
  await sessions.createPhoneAssignments(s, sup.house, sup.actor, { bidderUserId: phone[1]!, staffUserId: phoneRep, lotNumbers: ["6", "12"] });
  const prep = await sessions.preparation(s);
  report.scenarios.preparation = `blocking=${prep.blocking} warnings=${prep.warnings} ready=${prep.ready}`;
  await sessions.markReady(s, sup.actor, true);

  /* ---------------- media ---------------- */
  if (broadcast.media.available) {
    await broadcast.lifecycle(s, sup.actor, "START");
    report.media = "provider configured: broadcast room created (publisher must connect from a browser; see BroadcastStudio)";
  } else {
    report.media = "NOT CONFIGURED: LIVEKIT_* unset — no media room; video tests require the provider (documented)";
  }

  /* ---------------- helpers ---------------- */
  let operator = { userId: clerk, clientId: "sim-clerk-client", role: "AUCTIONEER" as HouseRole };
  const refresh = async () => (s = (await queries.sessionByAuction(auctionId))!);
  const timed = async <T>(fn: () => Promise<T>): Promise<T> => {
    const a = performance.now();
    try {
      return await fn();
    } finally {
      lat.push(performance.now() - a);
    }
  };
  const cmd = async (command: Parameters<LiveCommandService["command"]>[3]["command"], extra: Record<string, unknown> = {}) => {
    await refresh();
    const c = ctx(operator.userId, operator.role);
    const r = await timed(() => commands.command(s, c.house, c.actor, { command, idempotencyKey: k(command.toLowerCase()), clientId: operator.clientId, ...extra }, null));
    report.steps += 1;
    return r.body;
  };
  const control = async (userId: string, clientId: string, role: HouseRole, action: "ACQUIRE" | "TRANSFER" | "TAKEOVER" | "RENEW", toUserId?: string) => {
    await refresh();
    const c = ctx(userId, role);
    return commands.control(s, c.house, c.actor, { action, clientId, toUserId });
  };
  const version = async () => (await refresh(), (await queries.room(s, true)).currentLot!.bidding.stateVersion);
  const nextMin = async () => (await refresh(), (await queries.room(s, true)).currentLot!.bidding.nextMinimumBid!.amountMinor);
  const onlineBid = async (u: string, lotN: number) => {
    const amount = await nextMin();
    const r = await timed(() => engine.placeBid(lotRef(lotN), u, { amountMinor: amount, currency: "ILS", idempotencyKey: k("bid") }, null));
    report.steps += 1;
    return r;
  };
  const floorBid = async (paddle: string) => {
    await refresh();
    const c = ctx(operator.userId, operator.role);
    const r = await timed(async () => commands.staffBid(s, c.house, c.actor, { idempotencyKey: k("floor"), clientId: operator.clientId, amountMinor: await nextMin(), currency: "ILS", paddleNumber: paddle }, "FLOOR", null));
    report.steps += 1;
    return r;
  };
  const phoneBid = async (lotN: number, bidder: string) => {
    await refresh();
    const a = await prisma.livePhoneAssignment.findFirst({ where: { sessionId: s.id, lotId: lots[lotN - 1]!.id, bidderUserId: bidder } });
    const c = ctx(phoneRep, "SUPPORT");
    const r = await timed(async () => commands.staffBid(s, c.house, c.actor, { idempotencyKey: k("phone"), clientId: "sim-phone-client", amountMinor: await nextMin(), currency: "ILS", phoneAssignmentId: a!.id }, "TELEPHONE", null));
    report.steps += 1;
    return r;
  };
  /** The four interfaces' server views must agree on the authoritative state. */
  const check = async (label: string) => {
    await refresh();
    const sc = ctx(clerk, "AUCTIONEER");
    const ac = ctx(auctioneer, "AUCTIONEER");
    const [room, clerkView, auctView, hall] = await Promise.all([queries.room(s, true), staffView.snapshot(s, sc.house, sc.actor, null), staffView.snapshot(s, ac.house, ac.actor, null), queries.hall(s, "COMBINED")]);
    report.consistencyChecks += 1;
    const sig = (status: string, lot: { lotNumber: string; bidding: { status: string; currentPrice: { amountMinor: string } | null; nextMinimumBid: { amountMinor: string } | null; closingStage: number } } | null) =>
      `${status}|${lot?.lotNumber ?? "-"}|${lot?.bidding.status ?? "-"}|${lot?.bidding.currentPrice?.amountMinor ?? "-"}|${lot?.bidding.nextMinimumBid?.amountMinor ?? "-"}|${lot?.bidding.closingStage ?? "-"}`;
    const a = sig(room.status, room.currentLot);
    const b = sig(clerkView.status, clerkView.currentLot);
    const c = sig(auctView.status, auctView.currentLot);
    const d = sig(hall.status, hall.currentLot);
    if (new Set([a, b, c, d]).size !== 1) report.mismatches.push(`${label}: buyer=${a} clerk=${b} auctioneer=${c} hall=${d}`);
  };
  const sell = async () => {
    await cmd("GOING_ONCE");
    await check("going once");
    await cmd("GOING_TWICE");
    await check("going twice");
    return cmd("SELL", { expectedStateVersion: await version() });
  };
  const tally = (status: string) => (report.outcomes[status] = (report.outcomes[status] ?? 0) + 1);

  /* ---------------- run the auction ---------------- */
  await control(clerk, operator.clientId, "AUCTIONEER", "ACQUIRE");
  await cmd("START");
  await check("started");
  const skipped = 9;
  await refresh();
  // Skip lot 9 now; it is returned to after lot 12.
  {
    const c = ctx(operator.userId, operator.role);
    await commands.queue(s, c.actor, { action: "SKIP", lotNumber: String(skipped), clientId: operator.clientId });
    report.scenarios.skip = "lot 9 skipped, returned after lot 12";
  }
  const order = lots.map((_, i) => i + 1).filter((n) => n !== skipped);
  order.splice(order.indexOf(12) + 1, 0, skipped);

  for (const n of order) {
    if (n === 11) {
      const r = await cmd("WITHDRAW", { lotNumber: "11", reason: "Withdrawn by the consignor (simulation)" });
      tally(r.lot!.status);
      report.scenarios.withdraw = `lot 11 → ${r.lot!.status}`;
      continue;
    }
    if (n === 15) {
      // Operator handover: clerk → secondary operator (transfer, audited); the new operator renews and continues.
      await control(clerk, "sim-clerk-client", "AUCTIONEER", "TRANSFER", second);
      operator = { userId: second, clientId: "sim-second-client", role: "AUCTIONEER" };
      await control(second, operator.clientId, "AUCTIONEER", "RENEW");
      report.scenarios.handover = "lot 15: control transferred clerk → secondary operator";
    }
    if (n === 25) {
      await control(owner, "sim-supervisor-client", "OWNER", "TAKEOVER");
      operator = { userId: owner, clientId: "sim-supervisor-client", role: "OWNER" };
      report.scenarios.takeover = "lot 25: supervisor takeover";
    }
    const opened = await cmd("OPEN_LOT", { lotNumber: String(n) });
    if (opened.outcome !== "ACCEPTED") throw new Error(`open ${n}: ${opened.code}`);
    await check(`lot ${n} opened`);

    if (n === 5) {
      const r = await cmd("PASS", { expectedStateVersion: await version() });
      tally(r.lot!.status);
      report.scenarios.unsold = `lot 5 passed without bids → ${r.lot!.status}`;
      continue;
    }
    // Bidding: online + floor (+ telephone where assigned); advance maximums compete automatically.
    await onlineBid(online[n % online.length]!, n);
    await check(`lot ${n} online bid`);
    await floorBid(String(101 + (n % floor.length)));
    await check(`lot ${n} floor bid`);
    if ([1, 6, 10, 20].includes(n)) {
      await phoneBid(n, phone[0]!);
      await check(`lot ${n} phone bid`);
    }
    if (n === 13) {
      await cmd("PAUSE");
      // While paused the engine publishes no next minimum; any amount must be refused AUCTION_PAUSED.
      const during = await engine.placeBid(lotRef(n), online[1]!, { amountMinor: "100000000", currency: "ILS", idempotencyKey: k("bid") }, null);
      report.scenarios.pause = `lot 13: bid during pause → ${during.code}`;
      await check("paused");
      await cmd("RESUME");
    }
    if (n === 17) {
      // Buyer disconnect/reconnect: the committed outcome is recovered by key; snapshot equals.
      const keyB = k("bid");
      const amount = await nextMin();
      const first = await engine.placeBid(lotRef(n), online[3]!, { amountMinor: amount, currency: "ILS", idempotencyKey: keyB }, null);
      const recovered = await engine.lookupCommand(auctionId, online[3]!, keyB);
      const replay = await engine.placeBid(lotRef(n), online[3]!, { amountMinor: amount, currency: "ILS", idempotencyKey: keyB }, null);
      report.scenarios.reconnect = `lot 17: lookup ${recovered?.outcome}, retry replayed=${replay.replayed}, bids unchanged=${first.response.lot.bidCount === replay.response.lot.bidCount}`;
    }
    if (n === 3) {
      // New bid during the closing call: the lot returns to open bidding and must be called again.
      await cmd("GOING_ONCE");
      await cmd("GOING_TWICE");
      const v = await version();
      await onlineBid(online[4]!, n);
      const stale = await cmd("SELL", { expectedStateVersion: v });
      report.scenarios.bidDuringClosing = `lot 3: stale SELL → ${stale.code}; lot status ${stale.lot?.status}`;
      await check("closing interrupted");
    }
    const r = await sell();
    tally(r.lot!.outcome === "RESERVE_NOT_MET" ? "RESERVE_NOT_MET" : r.lot!.status);
    if (n === 7) report.scenarios.reserveNotMet = `lot 7 → ${r.lot!.outcome}`;
    await check(`lot ${n} closed`);
  }
  if (broadcast.media.available) {
    await broadcast.report(s, ctx(owner, "OWNER").actor, "RECONNECTING");
    report.scenarios.broadcastInterruption = "publisher reported RECONNECTING; bidding unaffected";
  }
  await cmd("END");
  await check("completed");

  /* ---------------- verification ---------------- */
  report.invariants = await verifyInvariants(prisma, auctionId);
  const awards = await prisma.auctionAward.count({ where: { auctionId } });
  report.scenarios.awards = `${awards} awards (SOLD lots: ${report.outcomes.SOLD ?? 0})`;
  const sorted = [...lat].sort((a, b) => a - b);
  const q = (p: number) => Math.round((sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0) * 10) / 10;
  report.latencyMs = { commands: sorted.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: Math.round((sorted[sorted.length - 1] ?? 0) * 10) / 10 };
  report.durationMs = Date.now() - t0;
  const out = path.resolve(import.meta.dirname, "../../../../.local/live-sim-report.json");
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(report, null, 2));
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  await app.close();
  if (report.mismatches.length || report.invariants.length) process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exit(1);
});
