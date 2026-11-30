/**
 * @find/db — server-side database access. Never import this from the web app.
 */
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "./generated/prisma/client.js";

/**
 * Plain PostgreSQL client for LISTEN/NOTIFY (package 03 realtime fan-out). Exported here so the
 * API does not need its own copy of the driver. Never used for authoritative writes.
 */
export const PgClient = pg.Client;
export type PgClient = InstanceType<typeof pg.Client>;

export * from "./generated/prisma/client.js";
export { DEMO_FIXTURE_KEYS, seedDatabase, SEED_SUMMARY, type SeedOptions, type SeedResult } from "./seed/seed.js";

export interface CreatePrismaClientOptions {
  connectionString: string;
  /** Emit Prisma warnings/errors through the given sink instead of stdout. */
  onLog?: (level: "warn" | "error", message: string) => void;
  /** Maximum pool size (pg default: 10). */
  poolMax?: number;
}

export function createPrismaClient({ connectionString, onLog, poolMax }: CreatePrismaClientOptions): PrismaClient {
  if (!connectionString) {
    throw new Error("DATABASE_URL is not configured");
  }
  // Every session runs in UTC. The pg driver adapter serialises JS Dates as UTC wall-clock time
  // and ignores the offset of timestamptz values it reads; with a non-UTC server TimeZone (e.g. a
  // local cluster in Asia/Jerusalem) Prisma-written instants and SQL now() would disagree by the
  // zone offset. Pinning the session to UTC makes both exact (ADR 0012).
  const adapter = new PrismaPg({ connectionString, options: "-c TimeZone=UTC", ...(poolMax ? { max: poolMax } : {}) });
  const client = new PrismaClient({
    adapter,
    log: onLog
      ? [
          { emit: "event", level: "warn" },
          { emit: "event", level: "error" },
        ]
      : [],
  });
  if (onLog) {
    client.$on("warn" as never, (e: { message: string }) => onLog("warn", e.message));
    client.$on("error" as never, (e: { message: string }) => onLog("error", e.message));
  }
  return client;
}

/**
 * Returns the database name from a PostgreSQL URL without exposing credentials.
 * Used by safety checks (e.g. refusing to run destructive test setup against a non-test DB).
 */
export function databaseNameFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return decodeURIComponent(parsed.pathname.replace(/^\//, "")) || null;
  } catch {
    return null;
  }
}
