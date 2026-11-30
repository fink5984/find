import { Injectable } from "@nestjs/common";
import { ROLE_PERMISSIONS, type HouseDashboardDto, type ManageHouseDto } from "@find/contracts";
import { PrismaService } from "../../database/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { toManageHouse } from "../admin/admin.service.js";
import type { Actor, HouseContext } from "../identity/guards.js";
import type { HouseSettingsDto } from "./dto.js";
import { manageAuctionSummarySelect, ManageMapper } from "./manage.mapper.js";

@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mapper: ManageMapper,
    private readonly audit: AuditService,
  ) {}

  async dashboard(house: HouseContext): Promise<HouseDashboardDto> {
    const db = this.prisma.client;
    const now = new Date();
    const [houseRow, grouped, totalLots, pendingRegistrations, upcomingRows, draftAuctions] = await Promise.all([
      db.auctionHouse.findUniqueOrThrow({ where: { id: house.id }, select: { slug: true, name: true, status: true, publicationStatus: true } }),
      db.auction.groupBy({ by: ["publicationStatus"], where: { houseId: house.id }, _count: { _all: true } }),
      db.lot.count({ where: { houseId: house.id } }),
      db.bidderRegistration.count({ where: { houseId: house.id, status: { in: ["PENDING", "INFO_REQUESTED"] } } }),
      db.auction.findMany({
        where: { houseId: house.id, publicationStatus: { in: ["DRAFT", "SCHEDULED", "PUBLISHED"] }, runState: { not: "CLOSED" }, startsAt: { gte: new Date(now.getTime() - 7 * 86_400_000) } },
        orderBy: { startsAt: "asc" },
        take: 6,
        select: manageAuctionSummarySelect,
      }),
      db.auction.findMany({ where: { houseId: house.id, publicationStatus: { in: ["DRAFT", "SCHEDULED", "PUBLISHED"] }, runState: { not: "CLOSED" } }, select: { id: true, slug: true, title: true, publicationStatus: true } }),
    ]);
    const count = (s: string) => grouped.find((g) => g.publicationStatus === s)?._count._all ?? 0;
    const pub = await db.lot.groupBy({ by: ["auctionId"], where: { auctionId: { in: upcomingRows.map((r) => r.id) }, publicationStatus: "PUBLISHED" }, _count: { _all: true } });
    const pubCounts = new Map(pub.map((p) => [p.auctionId, p._count._all]));

    // Outstanding publishing tasks: lots without images, draft lots in live catalogues, pending registrations.
    const tasks: HouseDashboardDto["tasks"] = [];
    for (const a of draftAuctions) {
      const [noImages, draftLots, pendingRegs] = await Promise.all([
        db.lot.count({ where: { auctionId: a.id, status: { not: "WITHDRAWN" }, images: { none: {} } } }),
        a.publicationStatus === "PUBLISHED" ? db.lot.count({ where: { auctionId: a.id, publicationStatus: "DRAFT" } }) : Promise.resolve(0),
        db.bidderRegistration.count({ where: { auctionId: a.id, status: { in: ["PENDING", "INFO_REQUESTED"] } } }),
      ]);
      if (noImages) tasks.push({ auctionSlug: a.slug, auctionTitle: a.title, code: "LOTS_WITHOUT_IMAGES", count: noImages });
      if (draftLots) tasks.push({ auctionSlug: a.slug, auctionTitle: a.title, code: "UNPUBLISHED_LOTS_IN_LIVE_CATALOGUE", count: draftLots });
      if (pendingRegs) tasks.push({ auctionSlug: a.slug, auctionTitle: a.title, code: "PENDING_REGISTRATIONS", count: pendingRegs });
      if (a.publicationStatus === "DRAFT") tasks.push({ auctionSlug: a.slug, auctionTitle: a.title, code: "DRAFT_NOT_PUBLISHED", count: 1 });
    }

    return {
      house: houseRow,
      role: house.role,
      permissions: [...ROLE_PERMISSIONS[house.role]],
      counts: {
        upcomingAuctions: upcomingRows.filter((r) => r.publicationStatus === "PUBLISHED").length,
        draftAuctions: count("DRAFT"),
        publishedAuctions: count("PUBLISHED"),
        scheduledAuctions: count("SCHEDULED"),
        totalLots,
        pendingRegistrations,
      },
      upcoming: upcomingRows.map((r) => this.mapper.auctionSummary(r, pubCounts.get(r.id) ?? 0)),
      tasks: tasks.slice(0, 20),
      recentActivity: await this.audit.recent(house.id, 10),
    };
  }

  async settings(house: HouseContext): Promise<ManageHouseDto> {
    return toManageHouse(await this.prisma.client.auctionHouse.findUniqueOrThrow({ where: { id: house.id } }));
  }

  async updateSettings(house: HouseContext, actor: Actor, input: HouseSettingsDto, requestId: string | null): Promise<ManageHouseDto> {
    const row = await this.prisma.client.auctionHouse.update({ where: { id: house.id }, data: { ...input } });
    await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "house.settings_updated", targetType: "auction_house", targetId: house.id, requestId, metadata: { fields: Object.keys(input) } });
    return toManageHouse(row);
  }
}
