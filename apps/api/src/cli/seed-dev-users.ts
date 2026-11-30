/**
 * `pnpm db:seed:users` — DEVELOPMENT ONLY. Creates demo accounts (verified) with the password
 * from DEV_SEED_PASSWORD and attaches them to the fictional seed houses. Idempotent: existing
 * accounts keep their password. Refuses to run in production. Prints emails only, never passwords.
 */
import { randomUUID } from "node:crypto";
import { NestFactory } from "@nestjs/core";
import type { HouseRole } from "@find/contracts";
import { AppModule } from "../app.module.js";
import { JsonLogger } from "../common/logger.js";
import { loadConfig } from "../config/app-config.js";
import { PrismaService } from "../database/prisma.service.js";
import { AuthService } from "../modules/identity/auth.service.js";

export const DEV_USERS: { email: string; name: string; superAdmin?: boolean; house?: string; role?: HouseRole }[] = [
  { email: "admin@find.example", name: "מנהלת הפלטפורמה", superAdmin: true },
  { email: "owner@beit-arava.example", name: "נועה ארבה", house: "beit-arava", role: "OWNER" },
  { email: "manager@beit-arava.example", name: "דניאל כהן", house: "beit-arava", role: "MANAGER" },
  { email: "editor@beit-arava.example", name: "מיכל לוי", house: "beit-arava", role: "CATALOG_EDITOR" },
  { email: "auctioneer@beit-arava.example", name: "יואב שלו", house: "beit-arava", role: "AUCTIONEER" },
  { email: "support@beit-arava.example", name: "רונית בר", house: "beit-arava", role: "SUPPORT" },
  { email: "viewer@beit-arava.example", name: "אורי גל", house: "beit-arava", role: "READ_ONLY" },
  { email: "owner@shaked.example", name: "תמר שקד", house: "shaked-rare-books", role: "OWNER" },
  { email: "owner@northlight.example", name: "Alex Morgan", house: "northlight-auctions", role: "OWNER" },
  { email: "buyer@find.example", name: "Dana Buyer" },
];

async function main(): Promise<void> {
  const config = loadConfig({ ...process.env, JOBS_ENABLED: "false" });
  if (config.nodeEnv === "production") throw new Error("seed-dev-users refuses to run in production");
  const password = process.env.DEV_SEED_PASSWORD ?? "";
  if (password.length < 10) throw new Error("Set DEV_SEED_PASSWORD (≥ 10 characters) in .env");

  const app = await NestFactory.createApplicationContext(AppModule.register(config, new JsonLogger("warn")), { logger: false });
  try {
    const prisma = app.get(PrismaService).client;
    const auth = app.get(AuthService);
    const hash = await auth.hashPassword(password);
    for (const u of DEV_USERS) {
      let user = await prisma.user.findUnique({ where: { email: u.email }, select: { id: true } });
      if (!user) {
        const id = randomUUID();
        user = await prisma.user.create({ data: { id, email: u.email, name: u.name, emailVerified: true, platformRole: u.superAdmin ? "SUPER_ADMIN" : "USER" }, select: { id: true } });
        await prisma.account.create({ data: { id: randomUUID(), accountId: id, providerId: "credential", userId: id, password: hash } });
      }
      if (u.house && u.role) {
        const house = await prisma.auctionHouse.findUnique({ where: { slug: u.house }, select: { id: true } });
        if (house) {
          await prisma.houseMembership.upsert({
            where: { houseId_userId: { houseId: house.id, userId: user.id } },
            create: { houseId: house.id, userId: user.id, role: u.role },
            update: { role: u.role, status: "ACTIVE" },
          });
        }
      }
      console.warn(`[seed-users] ${u.email}${u.superAdmin ? " (SUPER_ADMIN)" : ""}${u.role ? ` ${u.role} @ ${u.house}` : ""}`);
    }
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error("[seed-users] failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
