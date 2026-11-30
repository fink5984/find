/**
 * Category taxonomy administration (Phase 04.5).
 *  - No cycles: parent changes run under one advisory lock and walk the ancestor chain.
 *  - No deletion while anything depends on the category (lots of any kind, children).
 *  - Safe reassignment moves OPERATIONAL lots only; imported historical lots keep the category
 *    they were imported with (provenance), so such a category is deactivated, never deleted.
 */
import { Injectable } from "@nestjs/common";
import { SLUG_MAX_LENGTH, SLUG_PATTERN, type AdminCategoryDto, type CategoryInput } from "@find/contracts";
import { type Prisma } from "@find/db";
import { conflict, invalid, notFound } from "../../common/errors.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { MediaUrlService } from "../media/media-url.service.js";

type Tx = Prisma.TransactionClient;

@Injectable()
export class AdminCategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly urls: MediaUrlService,
  ) {}

  async list(): Promise<AdminCategoryDto[]> {
    const rows = await this.prisma.client.category.findMany({
      orderBy: [{ sortOrder: "asc" }, { slug: "asc" }],
      select: { id: true, slug: true, nameHe: true, nameEn: true, parentId: true, sortOrder: true, isActive: true, isFeatured: true, updatedAt: true, imageAsset: { select: { id: true, displayKey: true } }, _count: { select: { children: true } } },
    });
    const counts = await this.prisma.client.lot.groupBy({ by: ["categoryId", "isExternalHistorical"], where: { categoryId: { not: null } }, _count: { _all: true } });
    return rows.map((r) => ({
      id: r.id,
      slug: r.slug,
      name: { he: r.nameHe, en: r.nameEn },
      parentId: r.parentId,
      sortOrder: r.sortOrder,
      isActive: r.isActive,
      isFeatured: r.isFeatured,
      image: r.imageAsset ? { assetId: r.imageAsset.id, url: this.urls.url(r.imageAsset.displayKey) } : null,
      lotCount: {
        operational: counts.find((c) => c.categoryId === r.id && !c.isExternalHistorical)?._count._all ?? 0,
        historical: counts.find((c) => c.categoryId === r.id && c.isExternalHistorical)?._count._all ?? 0,
      },
      childCount: r._count.children,
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  private validate(input: Partial<CategoryInput>): void {
    if (input.slug !== undefined && (input.slug.length > SLUG_MAX_LENGTH || !SLUG_PATTERN.test(input.slug))) throw invalid("slug", "INVALID_SLUG");
    for (const f of ["nameHe", "nameEn"] as const) {
      const v = input[f];
      if (v !== undefined && (typeof v !== "string" || v.trim().length < 1 || v.length > 120)) throw invalid(f, "INVALID_NAME");
    }
    if (input.sortOrder !== undefined && (!Number.isInteger(input.sortOrder) || input.sortOrder < 0 || input.sortOrder > 100000)) throw invalid("sortOrder", "OUT_OF_RANGE");
  }

  private async assertImage(id: string | null | undefined): Promise<void> {
    if (!id) return;
    const a = await this.prisma.client.platformAsset.findFirst({ where: { id, purpose: "CATEGORY_IMAGE" }, select: { id: true } });
    if (!a) throw invalid("imageAssetId", "UNKNOWN_ASSET");
  }

  /** Refuses a parent that is the category itself or one of its descendants. */
  private async assertNoCycle(tx: Tx, id: string | null, parentId: string | null | undefined): Promise<void> {
    if (!parentId) return;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('category:tree'))`;
    let cursor: string | null = parentId;
    for (let depth = 0; cursor; depth++) {
      if (cursor === id) throw invalid("parentId", "CATEGORY_CYCLE");
      if (depth > 50) throw invalid("parentId", "CATEGORY_TOO_DEEP");
      const row: { parentId: string | null } | null = await tx.category.findUnique({ where: { id: cursor }, select: { parentId: true } });
      if (!row) throw invalid("parentId", "UNKNOWN_CATEGORY");
      cursor = row.parentId;
    }
  }

  private conflictOn(error: unknown): unknown {
    if ((error as { code?: string }).code === "P2002") return conflict("SLUG_TAKEN");
    return error;
  }

  async create(actorUserId: string, input: CategoryInput, requestId: string | null): Promise<AdminCategoryDto> {
    this.validate(input);
    await this.assertImage(input.imageAssetId);
    try {
      const id = await this.prisma.client.$transaction(async (tx) => {
        await this.assertNoCycle(tx, null, input.parentId);
        const last = await tx.category.findFirst({ orderBy: { sortOrder: "desc" }, select: { sortOrder: true } });
        const row = await tx.category.create({
          data: { slug: input.slug, nameHe: input.nameHe.trim(), nameEn: input.nameEn.trim(), parentId: input.parentId ?? null, sortOrder: input.sortOrder ?? (last?.sortOrder ?? 0) + 10, isActive: input.isActive ?? true, isFeatured: input.isFeatured ?? false, imageAssetId: input.imageAssetId ?? null },
          select: { id: true },
        });
        await this.audit.record({ actorUserId, action: "categories.created", targetType: "category", targetId: row.id, requestId, metadata: { slug: input.slug, parentId: input.parentId ?? null } }, tx);
        return row.id;
      });
      return (await this.list()).find((c) => c.id === id)!;
    } catch (error) {
      throw this.conflictOn(error);
    }
  }

  async update(actorUserId: string, id: string, input: Partial<CategoryInput> & { expectedUpdatedAt?: string }, requestId: string | null): Promise<AdminCategoryDto> {
    this.validate(input);
    await this.assertImage(input.imageAssetId);
    const current = await this.prisma.client.category.findUnique({ where: { id } });
    if (!current) throw notFound("Category");
    try {
      await this.prisma.client.$transaction(async (tx) => {
        if (input.parentId !== undefined) await this.assertNoCycle(tx, id, input.parentId);
        const data: Prisma.CategoryUncheckedUpdateInput = {
          ...(input.slug !== undefined ? { slug: input.slug } : {}),
          ...(input.nameHe !== undefined ? { nameHe: input.nameHe.trim() } : {}),
          ...(input.nameEn !== undefined ? { nameEn: input.nameEn.trim() } : {}),
          ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          ...(input.isFeatured !== undefined ? { isFeatured: input.isFeatured } : {}),
          ...(input.imageAssetId !== undefined ? { imageAssetId: input.imageAssetId } : {}),
        };
        // Optimistic concurrency: the edit must be based on the row the client last read.
        const expected = input.expectedUpdatedAt ? new Date(input.expectedUpdatedAt) : null;
        const n = await tx.category.updateMany({ where: { id, ...(expected ? { updatedAt: expected } : {}) }, data });
        if (n.count !== 1) throw conflict("CATEGORY_CHANGED_CONCURRENTLY");
        const before = { slug: current.slug, nameHe: current.nameHe, nameEn: current.nameEn, parentId: current.parentId, sortOrder: current.sortOrder, isActive: current.isActive, isFeatured: current.isFeatured, imageAssetId: current.imageAssetId };
        const fields = Object.keys(data);
        await this.audit.record({ actorUserId, action: "categories.updated", targetType: "category", targetId: id, requestId, metadata: { fields, previous: Object.fromEntries(fields.map((f) => [f, before[f as keyof typeof before]])), next: Object.fromEntries(fields.map((f) => [f, data[f as keyof typeof data]])) } }, tx);
      });
    } catch (error) {
      throw this.conflictOn(error);
    }
    return (await this.list()).find((c) => c.id === id)!;
  }

  /** Moves the operational lots of `id` to the target category. Historical lots stay where they are. */
  async reassign(actorUserId: string, id: string, input: { targetCategoryId: string; reason: string }, requestId: string | null): Promise<{ moved: number; historicalRemaining: number }> {
    if (input.targetCategoryId === id) throw invalid("targetCategoryId", "SAME_CATEGORY");
    if (!input.reason || input.reason.trim().length < 5) throw invalid("reason", "REASON_REQUIRED");
    const [source, target] = await Promise.all([
      this.prisma.client.category.findUnique({ where: { id }, select: { id: true } }),
      this.prisma.client.category.findUnique({ where: { id: input.targetCategoryId }, select: { id: true, isActive: true } }),
    ]);
    if (!source) throw notFound("Category");
    if (!target) throw invalid("targetCategoryId", "UNKNOWN_CATEGORY");
    if (!target.isActive) throw invalid("targetCategoryId", "TARGET_INACTIVE");
    return this.prisma.client.$transaction(async (tx) => {
      const moved = await tx.lot.updateMany({ where: { categoryId: id, isExternalHistorical: false }, data: { categoryId: input.targetCategoryId } });
      const historicalRemaining = await tx.lot.count({ where: { categoryId: id, isExternalHistorical: true } });
      await this.audit.record({ actorUserId, action: "categories.lots_reassigned", targetType: "category", targetId: id, requestId, metadata: { targetCategoryId: input.targetCategoryId, moved: moved.count, historicalRemaining, reason: input.reason.trim().slice(0, 500) } }, tx);
      return { moved: moved.count, historicalRemaining };
    });
  }

  async remove(actorUserId: string, id: string, requestId: string | null): Promise<void> {
    await this.prisma.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('category:tree'))`;
      const c = await tx.category.findUnique({ where: { id }, select: { slug: true, _count: { select: { lots: true, children: true } } } });
      if (!c) throw notFound("Category");
      if (c._count.children > 0) throw conflict("CATEGORY_HAS_CHILDREN");
      if (c._count.lots > 0) throw conflict("CATEGORY_IN_USE", [{ field: "lots", issue: `LOTS_${c._count.lots}` }]);
      await tx.category.delete({ where: { id } });
      await this.audit.record({ actorUserId, action: "categories.deleted", targetType: "category", targetId: id, requestId, metadata: { slug: c.slug } }, tx);
    });
  }
}
