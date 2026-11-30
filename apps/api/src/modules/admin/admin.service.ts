import { Injectable } from "@nestjs/common";
import { AUCTION_PUBLICATION_STATUSES, type AdminHouseDto, type AuctionPublicationStatus, type InvitationDto, type ManageAuctionSummaryDto, type ManageHouseDto, type MemberDto, type PageDto } from "@find/contracts";
import { type Prisma } from "@find/db";
import { conflict, notFound } from "../../common/errors.js";
import { skipTake, toPage } from "../../common/pagination.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import type { Actor } from "../identity/guards.js";
import { manageAuctionSummarySelect, ManageMapper } from "../manage/manage.mapper.js";
import { TeamService } from "../tenancy/team.service.js";

export interface AdminHouseInput {
  slug?: string;
  name?: string;
  description?: string | null;
  city?: string | null;
  countryCode?: string | null;
  timezone?: string;
  websiteUrl?: string | null;
  defaultCurrency?: string;
  publicationStatus?: "DRAFT" | "PUBLISHED";
}

const houseSelect = {
  id: true,
  slug: true,
  name: true,
  description: true,
  city: true,
  countryCode: true,
  timezone: true,
  websiteUrl: true,
  defaultCurrency: true,
  publicationStatus: true,
  status: true,
  suspendedAt: true,
  suspendedReason: true,
  createdAt: true,
  _count: { select: { memberships: { where: { status: "ACTIVE" } }, invitations: { where: { status: "PENDING" } } } },
} as const satisfies Prisma.AuctionHouseSelect;

export function toManageHouse(h: { id: string; slug: string; name: string; description: string | null; city: string | null; countryCode: string | null; timezone: string; websiteUrl: string | null; defaultCurrency: string; publicationStatus: "DRAFT" | "PUBLISHED"; status: "ACTIVE" | "SUSPENDED" }): ManageHouseDto {
  return { id: h.id, slug: h.slug, name: h.name, description: h.description, city: h.city, countryCode: h.countryCode, timezone: h.timezone, websiteUrl: h.websiteUrl, defaultCurrency: h.defaultCurrency, publicationStatus: h.publicationStatus, status: h.status };
}

/**
 * Platform administration. Every action is explicit and audited. Administrators manage houses
 * and invite their initial owner; they do NOT get access to house workspaces (no impersonation).
 */
@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly team: TeamService,
    private readonly mapper: ManageMapper,
  ) {}

  private async toDto(h: Prisma.AuctionHouseGetPayload<{ select: typeof houseSelect }>): Promise<AdminHouseDto> {
    const grouped = await this.prisma.client.auction.groupBy({ by: ["publicationStatus"], where: { houseId: h.id }, _count: { _all: true } });
    const auctionCounts = Object.fromEntries(AUCTION_PUBLICATION_STATUSES.map((s) => [s, 0])) as Record<AuctionPublicationStatus, number>;
    for (const g of grouped) auctionCounts[g.publicationStatus] = g._count._all;
    return {
      ...toManageHouse(h),
      suspendedAt: h.suspendedAt?.toISOString() ?? null,
      suspendedReason: h.suspendedReason,
      memberCount: h._count.memberships,
      pendingInvitations: h._count.invitations,
      auctionCounts,
      createdAt: h.createdAt.toISOString(),
    };
  }

  private async find(slug: string) {
    const h = await this.prisma.client.auctionHouse.findUnique({ where: { slug }, select: houseSelect });
    if (!h) throw notFound("House");
    return h;
  }

  async list(q: { q?: string; page: number; pageSize: number }): Promise<PageDto<AdminHouseDto>> {
    const where: Prisma.AuctionHouseWhereInput = q.q ? { OR: [{ name: { contains: q.q, mode: "insensitive" } }, { slug: { contains: q.q.toLowerCase() } }] } : {};
    const [total, rows] = await this.prisma.client.$transaction([
      this.prisma.client.auctionHouse.count({ where }),
      this.prisma.client.auctionHouse.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "asc" }], ...skipTake(q.page, q.pageSize), select: houseSelect }),
    ]);
    return toPage(await Promise.all(rows.map((r) => this.toDto(r))), total, q.page, q.pageSize);
  }

  async get(slug: string): Promise<AdminHouseDto> {
    return this.toDto(await this.find(slug));
  }

  async create(actor: Actor, input: Required<Pick<AdminHouseInput, "slug" | "name" | "timezone">> & AdminHouseInput, requestId: string | null): Promise<AdminHouseDto> {
    try {
      const h = await this.prisma.client.auctionHouse.create({
        data: {
          slug: input.slug,
          name: input.name,
          description: input.description ?? null,
          city: input.city ?? null,
          countryCode: input.countryCode ?? null,
          timezone: input.timezone,
          websiteUrl: input.websiteUrl ?? null,
          defaultCurrency: input.defaultCurrency ?? "ILS",
          publicationStatus: input.publicationStatus ?? "DRAFT",
        },
        select: { id: true, slug: true },
      });
      await this.audit.record({ actorUserId: actor.userId, houseId: h.id, action: "admin.house_created", targetType: "auction_house", targetId: h.id, requestId, metadata: { slug: h.slug } });
      return this.get(h.slug);
    } catch (error) {
      if ((error as { code?: string }).code === "P2002") throw conflict("SLUG_TAKEN");
      throw error;
    }
  }

  async update(actor: Actor, slug: string, input: AdminHouseInput, requestId: string | null): Promise<AdminHouseDto> {
    const h = await this.find(slug);
    try {
      const updated = await this.prisma.client.auctionHouse.update({ where: { id: h.id }, data: { ...input }, select: { slug: true } });
      await this.audit.record({ actorUserId: actor.userId, houseId: h.id, action: "admin.house_updated", targetType: "auction_house", targetId: h.id, requestId, metadata: { fields: Object.keys(input) } });
      return this.get(updated.slug);
    } catch (error) {
      if ((error as { code?: string }).code === "P2002") throw conflict("SLUG_TAKEN");
      throw error;
    }
  }

  async setStatus(actor: Actor, slug: string, status: "ACTIVE" | "SUSPENDED", reason: string | null, requestId: string | null): Promise<AdminHouseDto> {
    const h = await this.find(slug);
    await this.prisma.client.auctionHouse.update({
      where: { id: h.id },
      data: status === "SUSPENDED" ? { status, suspendedAt: new Date(), suspendedReason: reason } : { status, suspendedAt: null, suspendedReason: null },
    });
    await this.audit.record({ actorUserId: actor.userId, houseId: h.id, action: status === "SUSPENDED" ? "admin.house_suspended" : "admin.house_activated", targetType: "auction_house", targetId: h.id, requestId, metadata: { reason } });
    return this.get(slug);
  }

  async inviteOwner(actor: Actor, slug: string, email: string, requestId: string | null): Promise<InvitationDto> {
    const h = await this.find(slug);
    return this.team.invite(h.id, h.name, actor.userId, email, "OWNER", requestId);
  }

  async members(slug: string): Promise<{ members: MemberDto[]; invitations: InvitationDto[] }> {
    const h = await this.find(slug);
    const [members, invitations] = await Promise.all([
      this.prisma.client.houseMembership.findMany({ where: { houseId: h.id }, orderBy: { createdAt: "asc" }, select: { id: true, role: true, status: true, createdAt: true, user: { select: { id: true, name: true, email: true } } } }),
      this.prisma.client.houseInvitation.findMany({ where: { houseId: h.id }, orderBy: { createdAt: "desc" }, take: 100 }),
    ]);
    return {
      members: members.map((m) => ({ id: m.id, user: m.user, role: m.role, status: m.status, createdAt: m.createdAt.toISOString(), isSelf: false })),
      invitations: invitations.map((i) => ({ id: i.id, email: i.email, role: i.role, status: i.status, expiresAt: i.expiresAt.toISOString(), createdAt: i.createdAt.toISOString() })),
    };
  }

  /** Read-only overview of a house's auctions in every publication state. */
  async auctions(slug: string, q: { status?: AuctionPublicationStatus; page: number; pageSize: number }): Promise<PageDto<ManageAuctionSummaryDto>> {
    const h = await this.find(slug);
    const where: Prisma.AuctionWhereInput = { houseId: h.id, ...(q.status ? { publicationStatus: q.status } : {}) };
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
