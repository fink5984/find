import { existsSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "prisma/config";

// Load the repository-root .env for local development. Variables already present in the
// environment (CI, shells) take precedence; nothing is printed.
// Prisma CLI runs with packages/db as the working directory.
const rootEnv = path.resolve(process.cwd(), "../../.env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

/**
 * Migrations need a direct (non-pooled) connection when DATABASE_URL points at a pooler
 * (e.g. Neon's "-pooler" host). DIRECT_DATABASE_URL is used only when it addresses the SAME
 * database as DATABASE_URL (same name, same host once "-pooler" is removed). Test scripts
 * override DATABASE_URL with TEST_DATABASE_URL; a direct URL loaded from .env must never
 * redirect their migrations to the development database.
 */
function migrationUrl(): string {
  const pooled = process.env.DATABASE_URL ?? "";
  const direct = process.env.DIRECT_DATABASE_URL;
  if (!direct || !pooled) return pooled;
  try {
    const a = new URL(pooled);
    const b = new URL(direct);
    const sameDb = a.pathname === b.pathname && a.hostname.replace("-pooler", "") === b.hostname;
    return sameDb ? direct : pooled;
  } catch {
    return pooled;
  }
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    // Not using env() so that `prisma generate` works without a database configured.
    url: migrationUrl(),
  },
});
