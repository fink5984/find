import { randomUUID } from "node:crypto";
import { type INestApplication } from "@nestjs/common";
import type { HouseRole } from "@find/contracts";
import request from "supertest";
import { inject } from "vitest";
import { createApp } from "../src/app.factory.js";
import { JsonLogger } from "../src/common/logger.js";
import { loadConfig, type AppConfig } from "../src/config/app-config.js";
import { PrismaService } from "../src/database/prisma.service.js";
import { AuthService } from "../src/modules/identity/auth.service.js";

export const testDatabaseUrl = inject("testDatabaseUrl");
export const hasTestDb = testDatabaseUrl !== null;

export const ORIGIN = "http://localhost:3000";
export const TEST_PASSWORD = "Integration-Pass-9";

export function testConfig(overrides: Record<string, string> = {}): AppConfig {
  if (!testDatabaseUrl) throw new Error("No test database");
  return loadConfig({
    NODE_ENV: "test",
    DATABASE_URL: testDatabaseUrl,
    LOG_LEVEL: "error",
    MEDIA_BASE_URL: "/media",
    WEB_ORIGIN: ORIGIN,
    PUBLIC_WEB_URL: ORIGIN,
    AUTH_SECRET: "integration-test-secret-0123456789abcdef-xyz",
    RATE_LIMIT_ENABLED: "false",
    JOBS_ENABLED: "false",
    MAIL_TRANSPORT: "capture",
    STORAGE_DRIVER: "local",
    LOCAL_STORAGE_DIR: "../../.local/test-storage",
    DEV_TOOLS_ENABLED: "true",
    ...overrides,
  });
}

export async function createTestApp(overrides: Record<string, string> = {}): Promise<INestApplication> {
  const config = testConfig(overrides);
  // Set TEST_LOG=1 to see server-side error logs while debugging.
  const sink = process.env.TEST_LOG ? (line: string) => void process.stderr.write(`${line}\n`) : () => undefined;
  const app = await createApp(config, new JsonLogger("error", sink));
  await app.init();
  return app;
}

/** Unique suffix per test run so tests never collide with each other or with seed data. */
export const RUN = Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
export const uniqueEmail = (tag: string) => `${tag.toLowerCase()}.${RUN}.${Math.floor(Math.random() * 1e9).toString(36)}@test.example`;
/** Test houses are prefixed "t-" so global setup can remove leftovers from earlier runs. */
export const uniqueSlug = (tag: string) => `t-${tag}-${RUN}-${Math.floor(Math.random() * 1e6).toString(36)}`;

/** HTTP client bound to a session cookie (or anonymous). Always sends a trusted Origin. */
export class Client {
  constructor(
    readonly app: INestApplication,
    readonly cookie: string | null = null,
  ) {}
  private h(r: request.Test): request.Test {
    r.set("Origin", ORIGIN);
    if (this.cookie) r.set("Cookie", this.cookie);
    return r;
  }
  get(path: string) {
    return this.h(request(this.app.getHttpServer()).get(path));
  }
  post(path: string, body?: unknown) {
    return this.h(request(this.app.getHttpServer()).post(path)).send((body ?? {}) as object);
  }
  patch(path: string, body?: unknown) {
    return this.h(request(this.app.getHttpServer()).patch(path)).send((body ?? {}) as object);
  }
  put(path: string, body?: unknown) {
    return this.h(request(this.app.getHttpServer()).put(path)).send((body ?? {}) as object);
  }
  delete(path: string) {
    return this.h(request(this.app.getHttpServer()).delete(path));
  }
  upload(path: string, field: string, buffer: Buffer, filename: string) {
    return this.h(request(this.app.getHttpServer()).post(path)).attach(field, buffer, filename);
  }
}

export function cookieFrom(res: request.Response): string {
  const raw = res.headers["set-cookie"] as unknown as string[] | undefined;
  return (raw ?? []).map((c) => c.split(";")[0]).join("; ");
}

export async function signIn(app: INestApplication, email: string, password = TEST_PASSWORD): Promise<Client> {
  const res = await new Client(app).post("/api/auth/sign-in/email", { email, password });
  if (res.status !== 200) throw new Error(`sign-in failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  return new Client(app, cookieFrom(res));
}

export interface TestUser {
  id: string;
  email: string;
  client: Client;
}

/**
 * Creates a verified user directly (password hashed by the auth library) and signs in through
 * the real endpoint. Optionally adds a house membership or the SUPER_ADMIN role.
 */
export async function makeUser(app: INestApplication, opts: { tag?: string; houseId?: string; role?: HouseRole; superAdmin?: boolean; verified?: boolean } = {}): Promise<TestUser> {
  const prisma = app.get(PrismaService).client;
  const auth = app.get(AuthService);
  const email = uniqueEmail(opts.tag ?? "user");
  const id = randomUUID();
  await prisma.user.create({ data: { id, email, name: `Test ${opts.tag ?? "user"}`, emailVerified: opts.verified ?? true, platformRole: opts.superAdmin ? "SUPER_ADMIN" : "USER" } });
  await prisma.account.create({ data: { id: randomUUID(), accountId: id, providerId: "credential", userId: id, password: await auth.hashPassword(TEST_PASSWORD) } });
  if (opts.houseId && opts.role) await prisma.houseMembership.create({ data: { houseId: opts.houseId, userId: id, role: opts.role } });
  const client = opts.verified === false ? new Client(app) : await signIn(app, email);
  return { id, email, client };
}

/**
 * Test houses are DRAFT (publicly invisible) unless `published`, so they never disturb the
 * public-catalogue assertions of other files. Files that publish revert in afterAll.
 */
export async function makeHouse(app: INestApplication, tag = "house", published = false): Promise<{ id: string; slug: string }> {
  const prisma = app.get(PrismaService).client;
  const slug = uniqueSlug(tag);
  return prisma.auctionHouse.create({ data: { slug, name: `Test House ${tag}`, timezone: "Asia/Jerusalem", publicationStatus: published ? "PUBLISHED" : "DRAFT" }, select: { id: true, slug: true } });
}

export async function setHousePublished(app: INestApplication, houseId: string, published: boolean): Promise<void> {
  await app.get(PrismaService).client.auctionHouse.update({ where: { id: houseId }, data: { publicationStatus: published ? "PUBLISHED" : "DRAFT" } });
}

/** Latest captured email body for an address (capture transport). */
export async function lastMail(app: INestApplication, to: string, template?: string): Promise<string> {
  const prisma = app.get(PrismaService).client;
  const row = await prisma.outboundEmail.findFirst({ where: { toAddress: to.toLowerCase(), ...(template ? { template } : {}) }, orderBy: { createdAt: "desc" } });
  if (!row?.bodyText) throw new Error(`no captured mail for ${to}`);
  return row.bodyText;
}

export function linkIn(body: string): string {
  const m = /https?:\/\/\S+/.exec(body);
  if (!m) throw new Error("no link in mail");
  return m[0];
}

export const auctionInput = (overrides: Record<string, unknown> = {}) => ({
  title: `Test Auction ${RUN}`,
  format: "LIVE",
  currency: "ILS",
  timezone: "Asia/Jerusalem",
  startsAt: new Date(Date.now() + 10 * 86_400_000).toISOString(),
  buyerPremiumBps: 2000,
  taxRateBps: 1800,
  description: "Fictional integration-test auction.",
  terms: "Test terms.",
  ...overrides,
});

/** Keys that must never appear anywhere in a public response body. */
export const FORBIDDEN_KEYS = [
  "id",
  "houseId",
  "auctionId",
  "lotId",
  "categoryId",
  "publicationStatus",
  "sortOrder",
  "storageKey",
  "createdAt",
  "updatedAt",
  "reserve",
  "reserveMinor",
  "reservePrice",
  "reservePriceMinor",
  "internalNotes",
  "internalNote",
  "externalRef",
  "email",
];

export function collectKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => collectKeys(v, keys));
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      keys.add(k);
      collectKeys(v, keys);
    }
  }
  return keys;
}
