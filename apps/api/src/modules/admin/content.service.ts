/**
 * Website content administration (Phase 04.5): homepage hero copy, featured auctions/houses and
 * featured categories, all consumed by the EXISTING public layout (no new public sections).
 * Every public read composes the single visibility definition (catalog/visibility.ts): featuring
 * a draft, suspended or unauthorised target never makes it public.
 */
import { Injectable } from "@nestjs/common";
import type { ContentBlockDto, ContentBlockInput, FeaturedItemDto, FeaturedItemInput, PublicHomeContentDto } from "@find/contracts";
import { type Prisma } from "@find/db";
import { conflict, invalid, notFound } from "../../common/errors.js";
import { PrismaService } from "../../database/prisma.service.js";
import { uuidv7 } from "../auction-engine/infrastructure/ids.js";
import { AuditService } from "../audit/audit.service.js";
import { auctionSummarySelect, CatalogMapper } from "../catalog/catalog.mapper.js";
import { publicAuctionWhere, publicHouseWhere } from "../catalog/visibility.js";

const inSchedule = (now: Date): Prisma.FeaturedItemWhereInput => ({ isVisible: true, AND: [{ OR: [{ startsAt: null }, { startsAt: { lte: now } }] }, { OR: [{ endsAt: null }, { endsAt: { gt: now } }] }] });

function dates(input: { startsAt?: string | null; endsAt?: string | null }): { startsAt: Date | null | undefined; endsAt: Date | null | undefined } {
  const parse = (v: string | null | undefined, field: string) => {
    if (v === undefined) return undefined;
    if (v === null || v === "") return null;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) throw invalid(field, "INVALID_DATE");
    return d;
  };
  const startsAt = parse(input.startsAt, "startsAt");
  const endsAt = parse(input.endsAt, "endsAt");
  if (startsAt && endsAt && endsAt <= startsAt) throw invalid("endsAt", "MUST_BE_AFTER_START");
  return { startsAt, endsAt };
}

function text(v: string | null | undefined, field: string, max: number, required = false): string | null | undefined {
  if (v === undefined) return required ? (() => { throw invalid(field, "REQUIRED"); })() : undefined;
  if (v === null) return required ? (() => { throw invalid(field, "REQUIRED"); })() : null;
  const t = v.trim();
  if (!t) {
    if (required) throw invalid(field, "REQUIRED");
    return null;
  }
  if (t.length > max) throw invalid(field, "TOO_LONG");
  return t;
}

@Injectable()
export class ContentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mapper: CatalogMapper,
  ) {}

  /* ---------------- featured items ---------------- */

  async featured(): Promise<FeaturedItemDto[]> {
    const now = new Date();
    const rows = await this.prisma.client.featuredItem.findMany({
      orderBy: [{ kind: "asc" }, { position: "asc" }, { createdAt: "asc" }],
      include: { house: { select: { slug: true, name: true } }, auction: { select: { slug: true, title: true } } },
    });
    const publicAuctions = new Set((await this.prisma.client.auction.findMany({ where: { AND: [publicAuctionWhere, { id: { in: rows.map((r) => r.auctionId).filter((x): x is string => Boolean(x)) } }] }, select: { id: true } })).map((a) => a.id));
    const publicHouses = new Set((await this.prisma.client.auctionHouse.findMany({ where: { AND: [publicHouseWhere, { id: { in: rows.map((r) => r.houseId) } }] }, select: { id: true } })).map((h) => h.id));
    return rows.map((r) => {
      const scheduled = r.isVisible && (!r.startsAt || r.startsAt <= now) && (!r.endsAt || r.endsAt > now);
      const targetPublic = r.kind === "AUCTION" ? publicAuctions.has(r.auctionId!) : publicHouses.has(r.houseId);
      return {
        id: r.id,
        kind: r.kind as "AUCTION" | "HOUSE",
        target: { houseSlug: r.house.slug, houseName: r.house.name, auctionSlug: r.auction?.slug ?? null, auctionTitle: r.auction?.title ?? null },
        position: r.position,
        startsAt: r.startsAt?.toISOString() ?? null,
        endsAt: r.endsAt?.toISOString() ?? null,
        isVisible: r.isVisible,
        liveNow: scheduled && targetPublic,
        version: r.version,
      };
    });
  }

  async addFeatured(actorUserId: string, input: FeaturedItemInput, requestId: string | null): Promise<FeaturedItemDto> {
    if (input.kind !== "AUCTION" && input.kind !== "HOUSE") throw invalid("kind", "INVALID_OPTION");
    const house = await this.prisma.client.auctionHouse.findUnique({ where: { slug: input.houseSlug }, select: { id: true, isExternalHistorical: true } });
    if (!house) throw invalid("houseSlug", "UNKNOWN_HOUSE");
    let auctionId: string | null = null;
    if (input.kind === "AUCTION") {
      if (!input.auctionSlug) throw invalid("auctionSlug", "REQUIRED");
      const a = await this.prisma.client.auction.findFirst({ where: { houseId: house.id, slug: input.auctionSlug, isSandbox: false }, select: { id: true } });
      if (!a) throw invalid("auctionSlug", "UNKNOWN_AUCTION");
      auctionId = a.id;
    }
    const { startsAt, endsAt } = dates(input);
    const id = uuidv7();
    try {
      await this.prisma.client.$transaction(async (tx) => {
        const last = await tx.featuredItem.findFirst({ where: { kind: input.kind }, orderBy: { position: "desc" }, select: { position: true } });
        await tx.featuredItem.create({ data: { id, kind: input.kind, houseId: house.id, auctionId, position: input.position ?? (last?.position ?? 0) + 10, startsAt: startsAt ?? null, endsAt: endsAt ?? null, isVisible: input.isVisible ?? true, createdById: actorUserId } });
        await this.audit.record({ actorUserId, houseId: house.id, action: "content.featured_added", targetType: "featured_item", targetId: id, requestId, metadata: { kind: input.kind, auctionSlug: input.auctionSlug ?? null } }, tx);
      });
    } catch (error) {
      if ((error as { code?: string }).code === "P2002") throw conflict("ALREADY_FEATURED");
      throw error;
    }
    return (await this.featured()).find((f) => f.id === id)!;
  }

  async updateFeatured(actorUserId: string, id: string, input: { position?: number; startsAt?: string | null; endsAt?: string | null; isVisible?: boolean; expectedVersion: number }, requestId: string | null): Promise<FeaturedItemDto> {
    const current = await this.prisma.client.featuredItem.findUnique({ where: { id } });
    if (!current) throw notFound("Featured item");
    const d = dates(input);
    const startsAt = d.startsAt === undefined ? current.startsAt : d.startsAt;
    const endsAt = d.endsAt === undefined ? current.endsAt : d.endsAt;
    if (startsAt && endsAt && endsAt <= startsAt) throw invalid("endsAt", "MUST_BE_AFTER_START");
    if (input.position !== undefined && (!Number.isInteger(input.position) || input.position < 0 || input.position > 100000)) throw invalid("position", "OUT_OF_RANGE");
    const n = await this.prisma.client.featuredItem.updateMany({
      where: { id, version: input.expectedVersion },
      data: { ...(input.position !== undefined ? { position: input.position } : {}), startsAt, endsAt, ...(input.isVisible !== undefined ? { isVisible: input.isVisible } : {}), version: { increment: 1 } },
    });
    if (n.count !== 1) throw conflict("CONTENT_CHANGED_CONCURRENTLY");
    await this.audit.record({ actorUserId, houseId: current.houseId, action: "content.featured_updated", targetType: "featured_item", targetId: id, requestId, metadata: { previous: { position: current.position, startsAt: current.startsAt, endsAt: current.endsAt, isVisible: current.isVisible }, next: { position: input.position ?? current.position, startsAt, endsAt, isVisible: input.isVisible ?? current.isVisible } } });
    return (await this.featured()).find((f) => f.id === id)!;
  }

  async removeFeatured(actorUserId: string, id: string, requestId: string | null): Promise<void> {
    const current = await this.prisma.client.featuredItem.findUnique({ where: { id }, select: { houseId: true, kind: true } });
    if (!current) throw notFound("Featured item");
    await this.prisma.client.featuredItem.delete({ where: { id } });
    await this.audit.record({ actorUserId, houseId: current.houseId, action: "content.featured_removed", targetType: "featured_item", targetId: id, requestId, metadata: { kind: current.kind } });
  }

  /* ---------------- content blocks (homepage hero) ---------------- */

  private blockDto(r: Prisma.ContentBlockGetPayload<object>, now: Date): ContentBlockDto {
    return {
      id: r.id,
      slot: "HOME_HERO",
      eyebrow: { he: r.eyebrowHe, en: r.eyebrowEn },
      title: { he: r.titleHe, en: r.titleEn },
      body: { he: r.bodyHe, en: r.bodyEn },
      position: r.position,
      startsAt: r.startsAt?.toISOString() ?? null,
      endsAt: r.endsAt?.toISOString() ?? null,
      isVisible: r.isVisible,
      liveNow: r.isVisible && (!r.startsAt || r.startsAt <= now) && (!r.endsAt || r.endsAt > now),
      version: r.version,
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async blocks(): Promise<ContentBlockDto[]> {
    const now = new Date();
    const rows = await this.prisma.client.contentBlock.findMany({ where: { slot: "HOME_HERO" }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] });
    return rows.map((r) => this.blockDto(r, now));
  }

  private blockData(input: ContentBlockInput, partial: boolean) {
    const d = dates(input);
    return {
      ...(input.eyebrowHe !== undefined ? { eyebrowHe: text(input.eyebrowHe, "eyebrowHe", 80) } : {}),
      ...(input.eyebrowEn !== undefined ? { eyebrowEn: text(input.eyebrowEn, "eyebrowEn", 80) } : {}),
      ...(input.titleHe !== undefined || !partial ? { titleHe: text(input.titleHe, "titleHe", 160, true)! } : {}),
      ...(input.titleEn !== undefined || !partial ? { titleEn: text(input.titleEn, "titleEn", 160, true)! } : {}),
      ...(input.bodyHe !== undefined ? { bodyHe: text(input.bodyHe, "bodyHe", 600) } : {}),
      ...(input.bodyEn !== undefined ? { bodyEn: text(input.bodyEn, "bodyEn", 600) } : {}),
      ...(input.position !== undefined ? { position: input.position } : {}),
      ...(d.startsAt !== undefined ? { startsAt: d.startsAt } : {}),
      ...(d.endsAt !== undefined ? { endsAt: d.endsAt } : {}),
      ...(input.isVisible !== undefined ? { isVisible: input.isVisible } : {}),
    };
  }

  async createBlock(actorUserId: string, input: ContentBlockInput, requestId: string | null): Promise<ContentBlockDto> {
    const id = uuidv7();
    const data = this.blockData(input, false);
    await this.prisma.client.contentBlock.create({ data: { id, slot: "HOME_HERO", titleHe: data.titleHe!, titleEn: data.titleEn!, ...data, createdById: actorUserId, updatedById: actorUserId } });
    await this.audit.record({ actorUserId, action: "content.block_created", targetType: "content_block", targetId: id, requestId, metadata: { slot: "HOME_HERO" } });
    return this.blockDto(await this.prisma.client.contentBlock.findUniqueOrThrow({ where: { id } }), new Date());
  }

  async updateBlock(actorUserId: string, id: string, input: ContentBlockInput, requestId: string | null): Promise<ContentBlockDto> {
    const current = await this.prisma.client.contentBlock.findUnique({ where: { id } });
    if (!current) throw notFound("Content block");
    const data = this.blockData(input, true);
    const startsAt = data.startsAt === undefined ? current.startsAt : data.startsAt;
    const endsAt = data.endsAt === undefined ? current.endsAt : data.endsAt;
    if (startsAt && endsAt && endsAt <= startsAt) throw invalid("endsAt", "MUST_BE_AFTER_START");
    if (input.expectedVersion === undefined) throw invalid("expectedVersion", "REQUIRED");
    const n = await this.prisma.client.contentBlock.updateMany({ where: { id, version: input.expectedVersion }, data: { ...data, version: { increment: 1 }, updatedById: actorUserId } });
    if (n.count !== 1) throw conflict("CONTENT_CHANGED_CONCURRENTLY");
    await this.audit.record({ actorUserId, action: "content.block_updated", targetType: "content_block", targetId: id, requestId, metadata: { fields: Object.keys(data) } });
    return this.blockDto(await this.prisma.client.contentBlock.findUniqueOrThrow({ where: { id } }), new Date());
  }

  async removeBlock(actorUserId: string, id: string, requestId: string | null): Promise<void> {
    const n = await this.prisma.client.contentBlock.deleteMany({ where: { id } });
    if (n.count !== 1) throw notFound("Content block");
    await this.audit.record({ actorUserId, action: "content.block_removed", targetType: "content_block", targetId: id, requestId });
  }

  /* ---------------- public read ---------------- */

  async publicHome(locale: "he" | "en"): Promise<PublicHomeContentDto> {
    const now = new Date();
    const block = await this.prisma.client.contentBlock.findFirst({
      where: { slot: "HOME_HERO", isVisible: true, AND: [{ OR: [{ startsAt: null }, { startsAt: { lte: now } }] }, { OR: [{ endsAt: null }, { endsAt: { gt: now } }] }] },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    });
    const items = await this.prisma.client.featuredItem.findMany({ where: inSchedule(now), orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: { kind: true, auctionId: true, houseId: true } });
    const auctionIds = items.filter((i) => i.kind === "AUCTION" && i.auctionId).map((i) => i.auctionId!);
    const auctions = auctionIds.length ? await this.prisma.client.auction.findMany({ where: { AND: [publicAuctionWhere, { id: { in: auctionIds } }] }, select: { ...auctionSummarySelect, id: true } }) : [];
    const byId = new Map(auctions.map((a) => [a.id, a]));
    const houseIds = items.filter((i) => i.kind === "HOUSE").map((i) => i.houseId);
    const houses = houseIds.length ? await this.prisma.client.auctionHouse.findMany({ where: { AND: [publicHouseWhere, { id: { in: houseIds } }] }, select: { id: true, slug: true } }) : [];
    const houseSlug = new Map(houses.map((h) => [h.id, h.slug]));
    const categories = await this.prisma.client.category.findMany({ where: { isActive: true, isFeatured: true }, orderBy: [{ sortOrder: "asc" }, { slug: "asc" }], select: { slug: true } });
    return {
      hero: block ? { eyebrow: locale === "he" ? block.eyebrowHe : block.eyebrowEn, title: locale === "he" ? block.titleHe : block.titleEn, body: locale === "he" ? block.bodyHe : block.bodyEn } : null,
      featuredAuctions: auctionIds.filter((id) => byId.has(id)).map((id) => this.mapper.auctionSummary(byId.get(id)!)),
      featuredHouseSlugs: houseIds.filter((id) => houseSlug.has(id)).map((id) => houseSlug.get(id)!),
      featuredCategorySlugs: categories.map((c) => c.slug),
    };
  }
}
