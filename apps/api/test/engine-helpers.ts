/**
 * Fixtures for the auction-engine integration tests. Everything is fictional and lives in "t-"
 * houses / "@test.example" users of the dedicated test database (removed by global setup).
 */
import { randomUUID } from "node:crypto";
import { type INestApplication } from "@nestjs/common";
import type { HouseRole } from "@find/contracts";
import { PrismaService } from "../src/database/prisma.service.js";
import { verifyInvariants } from "../src/modules/auction-engine/application/invariants.js";
import { uuidv7 } from "../src/modules/auction-engine/infrastructure/ids.js";
import { RUN, uniqueEmail, uniqueSlug } from "./helpers.js";

let keyCounter = 0;
/** Unique idempotency key for a test command. */
export const key = (tag = "k") => `${tag}-${RUN}-${++keyCounter}-${Math.floor(Math.random() * 1e9).toString(36)}`;

export interface EngineFixture {
  houseId: string;
  houseSlug: string;
  auctionId: string;
  auctionSlug: string;
  lots: { id: string; lotNumber: string }[];
}

/** A published (or sandbox) auction with `lotCount` published lots, created directly in the DB. */
export async function makeAuction(
  app: INestApplication,
  opts: { houseId?: string; houseSlug?: string; format?: "LIVE" | "TIMED"; lotCount?: number; startingPrice?: bigint; reserves?: Record<number, bigint>; sandbox?: boolean; registrationRequired?: boolean; currency?: string; historical?: boolean } = {},
): Promise<EngineFixture> {
  const prisma = app.get(PrismaService).client;
  let houseId = opts.houseId;
  let houseSlug = opts.houseSlug;
  if (!houseId) {
    houseSlug = uniqueSlug("eng");
    houseId = (await prisma.auctionHouse.create({ data: { id: uuidv7(), slug: houseSlug, name: "Test Engine House", timezone: "Asia/Jerusalem", publicationStatus: "PUBLISHED" }, select: { id: true } })).id;
  }
  const auctionSlug = uniqueSlug("sale").slice(0, 60);
  const format = opts.format ?? "TIMED";
  const auction = await prisma.auction.create({
    data: {
      id: uuidv7(),
      houseId,
      slug: auctionSlug,
      title: "Fictional engine test sale",
      format,
      currency: opts.currency ?? "ILS",
      timezone: "Asia/Jerusalem",
      startsAt: new Date(Date.now() + 86_400_000),
      endsAt: format === "TIMED" ? new Date(Date.now() + 7 * 86_400_000) : null,
      publicationStatus: opts.sandbox ? "DRAFT" : "PUBLISHED",
      publishedAt: opts.sandbox ? null : new Date(),
      isSandbox: Boolean(opts.sandbox),
      registrationRequired: opts.registrationRequired ?? true,
      ...(opts.historical ? { isExternalHistorical: true, runState: "CLOSED" as const, sourceProvider: "test-feed", sourceHouseId: "h", sourceAuctionId: randomUUID() } : {}),
    },
    select: { id: true },
  });
  const lots: EngineFixture["lots"] = [];
  for (let i = 1; i <= (opts.lotCount ?? 3); i++) {
    const id = uuidv7();
    await prisma.lot.create({
      data: {
        id,
        houseId,
        auctionId: auction.id,
        lotNumber: String(i),
        sortOrder: i * 10,
        title: `Fictional lot ${i}`,
        startingPriceMinor: opts.startingPrice ?? 10_000n,
        reservePriceMinor: opts.reserves?.[i] ?? null,
        publicationStatus: "PUBLISHED",
        publishedAt: new Date(),
        ...(opts.historical ? { isExternalHistorical: true, status: "SOLD" as const, resultStatus: "SOLD" as const, soldPriceMinor: 150_000n, soldPriceBasis: "HAMMER" as const, sourceProvider: "test-feed", sourceHouseId: "h", sourceAuctionId: "a", sourceLotId: randomUUID() } : {}),
      },
    });
    lots.push({ id, lotNumber: String(i) });
  }
  return { houseId, houseSlug: houseSlug!, auctionId: auction.id, auctionSlug, lots };
}

/** Bulk-creates verified bidders with registrations (no sessions: for service-level tests). */
export async function makeBidders(app: INestApplication, auctionId: string, houseId: string, n: number, opts: { status?: "APPROVED" | "PENDING" | "SUSPENDED" | "REVOKED"; limitMinor?: bigint | null; perLotLimitMinor?: bigint | null; tag?: string } = {}): Promise<string[]> {
  const prisma = app.get(PrismaService).client;
  const ids = Array.from({ length: n }, () => randomUUID());
  await prisma.user.createMany({ data: ids.map((id, i) => ({ id, email: uniqueEmail(`${opts.tag ?? "bidder"}${i}`), name: `Test bidder ${i}`, emailVerified: true })) });
  await prisma.bidderRegistration.createMany({ data: ids.map((userId) => ({ id: uuidv7(), houseId, auctionId, userId, status: opts.status ?? "APPROVED", biddingLimitMinor: opts.limitMinor ?? null, perLotLimitMinor: opts.perLotLimitMinor ?? null })) });
  return ids;
}

export async function addMember(app: INestApplication, houseId: string, userId: string, role: HouseRole): Promise<void> {
  await app.get(PrismaService).client.houseMembership.create({ data: { houseId, userId, role } });
}

/** Invariant checks live in the engine module (shared with the simulator CLI). */
export async function checkInvariants(app: INestApplication, auctionId: string): Promise<string[]> {
  return verifyInvariants(app.get(PrismaService).client, auctionId);
}
