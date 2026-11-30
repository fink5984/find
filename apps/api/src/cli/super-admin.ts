/**
 * Super Admin provisioning (Phase 04.5) — an explicit, protected operations command.
 *
 * Security model:
 *   - no account and no password are ever created here: the person first registers normally and
 *     verifies their e-mail; this command only grants (or revokes) the platform role;
 *   - nobody can grant themselves the role through the web application or the API;
 *   - requires the deliberate confirmation flag `--confirm <email>` (typed twice) and runs against
 *     the DATABASE_URL of the shell it is started in — run it only in the intended environment;
 *   - refuses to revoke the last Super Admin; every change is written to the audit trail.
 *
 * Usage (after `pnpm --filter @find/api build`):
 *   pnpm --filter @find/api super-admin list
 *   pnpm --filter @find/api super-admin grant  --email someone@example.com --confirm someone@example.com
 *   pnpm --filter @find/api super-admin revoke --email someone@example.com --confirm someone@example.com
 */
import { createPrismaClient, databaseNameFromUrl } from "@find/db";
import { uuidv7 } from "../modules/auction-engine/infrastructure/ids.js";

const arg = (n: string): string | undefined => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

function out(line: string): void {
  process.stdout.write(`${line}\n`);
}

async function main(): Promise<void> {
  const command = process.argv[2];
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");
  if (!["list", "grant", "revoke"].includes(command ?? "")) throw new Error("Usage: super-admin list | grant --email E --confirm E | revoke --email E --confirm E");
  const prisma = createPrismaClient({ connectionString: url });
  try {
    out(`database: ${databaseNameFromUrl(url) ?? "?"}`);
    if (command === "list") {
      const rows = await prisma.user.findMany({ where: { platformRole: "SUPER_ADMIN" }, select: { email: true, name: true, status: true, createdAt: true }, orderBy: { createdAt: "asc" } });
      for (const r of rows) out(`${r.email}\t${r.name}\t${r.status}\t${r.createdAt.toISOString()}`);
      out(`${rows.length} super admin(s)`);
      return;
    }
    const email = arg("email")?.trim().toLowerCase();
    if (!email || arg("confirm")?.trim().toLowerCase() !== email) throw new Error("Refusing: pass --email and the same address again with --confirm.");
    const user = await prisma.user.findUnique({ where: { email }, select: { id: true, emailVerified: true, status: true, platformRole: true } });
    if (!user) throw new Error("No account with this e-mail. The person must register and verify their e-mail first.");
    if (command === "grant") {
      if (!user.emailVerified) throw new Error("The account's e-mail is not verified.");
      if (user.status !== "ACTIVE") throw new Error("The account is not active.");
      if (user.platformRole === "SUPER_ADMIN") return out("Already a super admin; nothing changed.");
      await prisma.$transaction([
        prisma.user.update({ where: { id: user.id }, data: { platformRole: "SUPER_ADMIN" } }),
        prisma.auditEvent.create({ data: { id: uuidv7(), actorUserId: null, houseId: null, action: "platform.super_admin_granted_cli", targetType: "user", targetId: user.id, metadata: { via: "cli" } } }),
      ]);
      out("Granted SUPER_ADMIN.");
      return;
    }
    if (user.platformRole !== "SUPER_ADMIN") return out("Not a super admin; nothing changed.");
    const admins = await prisma.user.count({ where: { platformRole: "SUPER_ADMIN", status: "ACTIVE" } });
    if (admins <= 1) throw new Error("Refusing to revoke the last active super admin.");
    await prisma.$transaction([
      prisma.user.update({ where: { id: user.id }, data: { platformRole: "USER" } }),
      prisma.session.deleteMany({ where: { userId: user.id } }),
      prisma.auditEvent.create({ data: { id: uuidv7(), actorUserId: null, houseId: null, action: "platform.super_admin_revoked_cli", targetType: "user", targetId: user.id, metadata: { via: "cli" } } }),
    ]);
    out("Revoked SUPER_ADMIN and signed the account out everywhere.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
