import { Injectable } from "@nestjs/common";
import { AUCTION_PUBLICATION_STATUSES, type AdminHouseDto, type AuctionPublicationStatus, type InvitationDto, type ManageAuctionSummaryDto, type MemberDto, type PageDto } from "@find/contracts";
import { type Prisma } from "@find/db";
import { conflict, invalid, notFound } from "../../common/errors.js";
import { skipTake, toPage } from "../../common/pagination.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import type { Actor } from "../identity/guards.js";
import { manageAuctionSummarySelect, ManageMapper } from "../manage/manage.mapper.js";
import { SettingsService } from "../settings/settings.service.js";
import { houseProfileSelect, HouseProfileService, type HouseProfileInput, type HouseProfileRow } from "../tenancy/house-profile.service.js";
import { TeamService } from "../tenancy/team.service.js";

export interface AdminHouseInput extends HouseProfileInput {
  slug?: string;
}

const adminHouseSelect = {
  ...houseProfileSelect,
  suspendedAt: true,
  suspendedReason: true,
  createdAt: true,
  _count: { select: { memberships: { where: { status: "ACTIVE" } }, invitations: { where: { status: "PENDING" } } } },
} as const satisfies Prisma.AuctionHouseSelect;

type AdminHouseRow = Prisma.AuctionHouseGetPayload<{ select: typeof adminHouseSelect }>;

/**
 * Platform administration of houses. Every action is explicit and audited. Administrators manage
 * houses and invite their initial owner; they do NOT become members of houses and get no access to
 * house workspaces (no impersonation). Imported historical profiles stay separate: they never get
 * owners or staff through this service.
 */
@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly team: TeamService,
    private readonly mapper: ManageMapper,
    private readonly profiles: HouseProfileService,
    private readonly settings: SettingsService,
  ) {}

  private async toDtos(rows: AdminHouseRow[]): Promise<AdminHouseDto[]> {
    const ids = rows.map((r) => r.id);
    const [grouped, owners] = await Promise.all([
      this.prisma.client.auction.groupBy({ by: ["houseId", "publicationStatus"], where: { houseId: { in: ids } }, _count: { _all: true } }),
      this.prisma.client.houseMembership.groupBy({ by: ["houseId"], where: { houseId: { in: ids }, role: "OWNER", status: "ACTIVE" }, _count: { _all: true } }),
    ]);
    return rows.map((h) => {
      const auctionCounts = Object.fromEntries(AUCTION_PUBLICATION_STATUSES.map((s) => [s, 0])) as Record<AuctionPublicationStatus, number>;
      for (const g of grouped) if (g.houseId === h.id) auctionCounts[g.publicationStatus] = g._count._all;
      return {
        ...this.profiles.toDto(h as HouseProfileRow),
        suspendedAt: h.suspendedAt?.toISOString() ?? null,
        suspendedReason: h.suspendedReason,
        memberCount: h._count.memberships,
        pendingInvitations: h._count.invitations,
        ownerCount: owners.find((o) => o.houseId === h.id)?._count._all ?? 0,
        auctionCounts,
        createdAt: h.createdAt.toISOString(),
      };
    });
  }

  private async find(slug: string): Promise<AdminHouseRow> {
    const h = await this.prisma.client.auctionHouse.findUnique({ where: { slug }, select: adminHouseSelect });
    if (!h) throw notFound("House");
    return h;
  }

  async list(q: { q?: string; status?: "ACTIVE" | "SUSPENDED"; kind?: "OPERATIONAL" | "HISTORICAL"; page: number; pageSize: number }): Promise<PageDto<AdminHouseDto>> {
    const where: Prisma.AuctionHouseWhereInput = {
      ...(q.q ? { OR: [{ name: { contains: q.q, mode: "insensitive" } }, { slug: { contains: q.q.toLowerCase() } }, { city: { contains: q.q, mode: "insensitive" } }] } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.kind ? { isExternalHistorical: q.kind === "HISTORICAL" } : {}),
    };
    const [total, rows] = await this.prisma.client.$transaction([
      this.prisma.client.auctionHouse.count({ where }),
      this.prisma.client.auctionHouse.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "asc" }], ...skipTake(q.page, q.pageSize), select: adminHouseSelect }),
    ]);
    return toPage(await this.toDtos(rows), total, q.page, q.pageSize);
  }

  async get(slug: string): Promise<AdminHouseDto> {
    return (await this.toDtos([await this.find(slug)]))[0]!;
  }

  async idOf(slug: string): Promise<string> {
    return (await this.find(slug)).id;
  }

  /** New operational house. Currency and timezone default to the platform settings (NEW_HOUSES). */
  async create(actor: Actor, input: AdminHouseInput & { slug: string; name: string }, requestId: string | null): Promise<AdminHouseDto> {
    const [defaultCurrency, supported, defaultTimezone] = await Promise.all([
      this.settings.platform<string>("platform.defaultCurrency"),
      this.settings.platform<string[]>("platform.supportedCurrencies"),
      this.settings.platform<string>("platform.defaultTimezone"),
    ]);
    const currency = input.defaultCurrency ?? defaultCurrency;
    if (!supported.includes(currency)) throw invalid("defaultCurrency", "NOT_IN_SUPPORTED_LIST");
    try {
      const h = await this.prisma.client.auctionHouse.create({
        data: {
          slug: input.slug,
          name: input.name,
          description: input.description ?? null,
          city: input.city ?? null,
          countryCode: input.countryCode ?? null,
          timezone: input.timezone ?? defaultTimezone,
          websiteUrl: input.websiteUrl ?? null,
          defaultCurrency: currency,
          publicationStatus: input.publicationStatus ?? "DRAFT",
          addressLine: input.addressLine ?? null,
          postalCode: input.postalCode ?? null,
          contactEmail: input.contactEmail ?? null,
          contactPhone: input.contactPhone ?? null,
        },
        select: { id: true, slug: true },
      });
      await this.audit.record({ actorUserId: actor.userId, houseId: h.id, action: "admin.house_created", targetType: "auction_house", targetId: h.id, requestId, metadata: { slug: h.slug, currency } });
      return this.get(h.slug);
    } catch (error) {
      if ((error as { code?: string }).code === "P2002") throw conflict("SLUG_TAKEN");
      throw error;
    }
  }

  async update(actor: Actor, slug: string, input: AdminHouseInput, requestId: string | null): Promise<AdminHouseDto> {
    const h = await this.find(slug);
    const updated = await this.profiles.update(h.id, input, actor.userId, requestId, "admin.house_updated");
    return this.get(updated.slug);
  }

  async setStatus(actor: Actor, slug: string, status: "ACTIVE" | "SUSPENDED", reason: string | null, requestId: string | null): Promise<AdminHouseDto> {
    const h = await this.find(slug);
    if (h.status === status) throw conflict(status === "SUSPENDED" ? "ALREADY_SUSPENDED" : "ALREADY_ACTIVE");
    await this.prisma.client.auctionHouse.update({
      where: { id: h.id },
      data: status === "SUSPENDED" ? { status, suspendedAt: new Date(), suspendedReason: reason } : { status, suspendedAt: null, suspendedReason: null },
    });
    await this.audit.record({ actorUserId: actor.userId, houseId: h.id, action: status === "SUSPENDED" ? "admin.house_suspended" : "admin.house_activated", targetType: "auction_house", targetId: h.id, requestId, metadata: { reason, previous: h.status, next: status } });
    return this.get(slug);
  }

  /** Initial owner invitation. Never for imported historical profiles (no artificial owners). */
  async inviteOwner(actor: Actor, slug: string, email: string, requestId: string | null): Promise<InvitationDto> {
    const h = await this.find(slug);
    if (h.isExternalHistorical) throw conflict("HISTORICAL_HOUSE_NOT_OPERATIONAL");
    return this.team.invite(h.id, h.name, actor.userId, email, "OWNER", requestId);
  }

  async members(slug: string): Promise<{ members: MemberDto[]; invitations: InvitationDto[] }> {
    const h = await this.find(slug);
    const [members, invitations] = await Promise.all([
      this.prisma.client.houseMembership.findMany({ where: { houseId: h.id }, orderBy: { createdAt: "asc" }, select: { id: true, role: true, status: true, createdAt: true, user: { select: { id: true, name: true, email: true } } } }),
      this.prisma.client.houseInvitation.findMany({ where: { houseId: h.id }, orderBy: { createdAt: "desc" }, take: 100 }),
    ]);
    const now = new Date();
    return {
      members: members.map((m) => ({ id: m.id, user: m.user, role: m.role, status: m.status, createdAt: m.createdAt.toISOString(), isSelf: false })),
      invitations: invitations.map((i) => ({ id: i.id, email: i.email, role: i.role, status: i.status === "PENDING" && i.expiresAt < now ? "EXPIRED" : i.status, expiresAt: i.expiresAt.toISOString(), createdAt: i.createdAt.toISOString() })),
    };
  }

  /** Read-only overview of a house's auctions in every publication state. */
  async auctions(slug: string, q: { status?: AuctionPublicationStatus; page: number; pageSize: number }): Promise<PageDto<ManageAuctionSummaryDto>> {
    const h = await this.find(slug);
    const where: Prisma.AuctionWhereInput = { houseId: h.id, isSandbox: false, ...(q.status ? { publicationStatus: q.status } : {}) };
    const [total, rows] = await this.prisma.client.$transaction([
      this.prisma.client.auction.count({ where }),
      this.prisma.client.auction.findMany({ where, orderBy: [{ startsAt: "desc" }, { id: "asc" }], ...skipTake(q.page, q.pageSize), select: manageAuctionSummarySelect }),
    ]);
    const pub = await this.prisma.client.lot.groupBy({ by: ["auctionId"], where: { auctionId: { in: rows.map((r) => r.id) }, publicationStatus: "PUBLISHED" }, _count: { _all: true } });
    const counts = new Map(pub.map((p) => [p.auctionId, p._count._all]));
    return toPage(
      rows.map((r) => this.mapper.auctionSummary(r, counts.get(r.id) ?? 0)),
      total,
      q.page,
      q.pageSize,
    );
  }
}
