/**
 * Classification of database failures for bounded retries. Only conflicts that are SAFE to retry
 * from scratch are transient: the whole transaction is rolled back by PostgreSQL, so a retry
 * re-reads the authoritative state and re-validates everything.
 */

const TRANSIENT_SQLSTATES = new Set([
  "40001", // serialization_failure
  "40P01", // deadlock_detected
  "55P03", // lock_not_available (lock_timeout)
  "57014", // query_canceled (statement_timeout)
  "08006", // connection_failure
  "08003", // connection_does_not_exist
  "57P01", // admin_shutdown
]);

const TRANSIENT_PRISMA_CODES = new Set(["P2034", "P2028", "P1001", "P1002", "P1017"]);

function collectCodes(error: unknown, out: string[] = [], depth = 0): string[] {
  if (!error || typeof error !== "object" || depth > 5) return out;
  const e = error as { code?: unknown; meta?: unknown; cause?: unknown; originalCode?: unknown; message?: unknown };
  if (typeof e.code === "string") out.push(e.code);
  if (typeof e.originalCode === "string") out.push(e.originalCode);
  if (e.meta && typeof e.meta === "object") {
    const m = e.meta as { code?: unknown; driverAdapterError?: unknown };
    if (typeof m.code === "string") out.push(m.code);
    collectCodes(m.driverAdapterError, out, depth + 1);
  }
  collectCodes(e.cause, out, depth + 1);
  if (typeof e.message === "string") {
    for (const m of e.message.matchAll(/\b(40001|40P01|55P03|57014)\b/g)) out.push(m[1]!);
    if (/deadlock detected|could not serialize|lock timeout|canceling statement due to lock timeout/i.test(e.message)) out.push("40001");
  }
  return out;
}

export function isTransientDbError(error: unknown): boolean {
  return collectCodes(error).some((c) => TRANSIENT_SQLSTATES.has(c) || TRANSIENT_PRISMA_CODES.has(c));
}

export function isUniqueViolation(error: unknown): boolean {
  return collectCodes(error).some((c) => c === "23505" || c === "P2002");
}

/** SQLSTATE label for metrics/logs (never the message, which may contain values). */
export function dbErrorLabel(error: unknown): string {
  return collectCodes(error)[0] ?? "unknown";
}
