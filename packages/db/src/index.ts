/**
 * @find/db — server-side database access. Never import this from the web app.
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";

export * from "./generated/prisma/client.js";
export { DEMO_FIXTURE_KEYS, seedDatabase, SEED_SUMMARY, type SeedOptions, type SeedResult } from "./seed/seed.js";

export interface CreatePrismaClientOptions {
  connectionString: string;
  /** Emit Prisma warnings/errors through the given sink instead of stdout. */
  onLog?: (level: "warn" | "error", message: string) => void;
}

export function createPrismaClient({ connectionString, onLog }: CreatePrismaClientOptions): PrismaClient {
  if (!connectionString) {
    throw new Error("DATABASE_URL is not configured");
  }
  const adapter = new PrismaPg({ connectionString });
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
