/**
 * Platform-controlled house limits (Phase 04.5). Each limit is a HOUSE setting that only platform
 * administrators may change (registry: group "limits"), inheriting a platform default. `null`
 * means "no limit". Limits are checked when something new is created; nothing that already exists
 * is removed or changed when a limit is lowered.
 */
import { conflict } from "../../common/errors.js";
import type { PrismaService } from "../../database/prisma.service.js";
import type { SettingsService } from "./settings.service.js";

export async function assertLotLimit(db: PrismaService["client"], settings: SettingsService, houseId: string, auctionId: string, adding: number): Promise<void> {
  if (adding <= 0) return;
  const limit = await settings.house<number | null>(houseId, "limits.maxLotsPerAuction");
  if (limit === null) return;
  const count = await db.lot.count({ where: { auctionId } });
  if (count + adding > limit) throw conflict("HOUSE_LIMIT_LOTS_PER_AUCTION", [{ field: "lots", issue: `LIMIT_${limit}` }]);
}

export async function assertStaffLimit(db: PrismaService["client"], settings: SettingsService, houseId: string): Promise<void> {
  const limit = await settings.house<number | null>(houseId, "limits.maxStaffMembers");
  if (limit === null) return;
  const [members, pending] = await Promise.all([
    db.houseMembership.count({ where: { houseId, status: { in: ["ACTIVE", "SUSPENDED"] } } }),
    db.houseInvitation.count({ where: { houseId, status: "PENDING", expiresAt: { gt: new Date() } } }),
  ]);
  if (members + pending >= limit) throw conflict("HOUSE_LIMIT_STAFF_MEMBERS", [{ field: "members", issue: `LIMIT_${limit}` }]);
}
