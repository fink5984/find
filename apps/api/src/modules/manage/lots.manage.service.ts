import { Injectable } from "@nestjs/common";
import { normalizeLotNumber, type BulkResultDto, type ManageLotDto, type PageDto } from "@find/contracts";
import { type Prisma } from "@find/db";
import { conflict, invalid, notFound } from "../../common/errors.js";
import { skipTake, toPage } from "../../common/pagination.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { lockForCatalogEdit } from "../auction-engine/infrastructure/engine.repository.js";
import { escapeLike } from "../catalog/visibility.js";
import type { Actor, HouseContext } from "../identity/guards.js";
import { MediaService } from "../media/media.service.js";
import { assertLotLimit } from "../settings/limits.js";
import { SettingsService } from "../settings/settings.service.js";
import type { BulkLotDto, LotInputDto, LotListQueryDto, LotPatchDto } from "./dto.js";
import { manageLotSelect, ManageMapper } from "./manage.mapper.js";

const big = (v: string | null | undefined): bigint | null | undefined => (v === undefined ? undefined : v === null ? null : BigInt(v));

function cleanTags(tags: string[] | undefined): string[] | undefined {
  if (!tags) return undefined;
  return [...new Set(tags.map((t) => t.trim()).filter(Boolean))].slice(0, 20);
}

@Injectable()
export class ManageLotsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mapper: ManageMapper,
    private readonly audit: AuditService,
    private readonly media: MediaService,
    private readonly settings: SettingsService,
  ) {}

  /** Platform-controlled house limit (Phase 04.5): maximum lots in one auction. */
  private async assertLotLimit(houseId: string, auctionId: string, adding: number): Promise<void> {
    await assertLotLimit(this.prisma.client, this.settings, houseId, auctionId, adding);
  }

  /** Resolves an auction strictly inside the house; editing is refused for closed-out auctions. */
  private async auction(house: HouseContext, slug: string, forEdit: boolean) {
    const a = await this.prisma.client.auction.findFirst({ where: { houseId: house.id, slug }, select: { id: true, currency: true, publicationStatus: true } });
    if (!a) throw notFound("Auction");
    if (forEdit && (a.publicationStatus === "CANCELLED" || a.publicationStatus === "ARCHIVED")) throw conflict("AUCTION_LOCKED");
    return a;
  }

  private async lotInHouse(house: HouseContext, auctionId: string, lotId: string) {
    const lot = await this.prisma.client.lot.findFirst({ where: { id: lotId, auctionId, houseId: house.id }, select: { id: true, lotNumber: true, publicationStatus: true, status: true, updatedAt: true, estimateLowMinor: true, estimateHighMinor: true } });
    if (!lot) throw notFound("Lot");
    return lot;
  }

  private async categoryId(slug: string | null | undefined): Promise<string | null | undefined> {
    if (slug === undefined) return undefined;
    if (slug === null) return null;
    const c = await this.prisma.client.category.findUnique({ where: { slug }, select: { id: true } });
    if (!c) throw invalid("categorySlug", "INVALID_CATEGORY");
    return c.id;
  }

  private checkEstimates(low: bigint | null, high: bigint | null): void {
    if (low !== null && high !== null && low > high) throw invalid("estimateHighMinor", "ESTIMATE_RANGE");
  }

  async list(house: HouseContext, auctionSlug: string, q: LotListQueryDto): Promise<PageDto<ManageLotDto>> {
    const a = await this.auction(house, auctionSlug, false);
    const filters: Prisma.LotWhereInput[] = [{ auctionId: a.id, houseId: house.id }];
    if (q.publication) filters.push({ publicationStatus: q.publication });
    if (q.category) filters.push({ category: { slug: q.category } });
    if (q.missingImages === "true") filters.push({ images: { none: {} } });
    if (q.q) {
      const p = escapeLike(q.q);
      filters.push({ OR: [{ title: { contains: p, mode: "insensitive" } }, { lotNumber: q.q.trim().toUpperCase() }, { externalRef: { contains: p, mode: "insensitive" } }, { tags: { has: q.q.trim() } }] });
    }
    const where = { AND: filters };
    const [total, rows] = await this.prisma.client.$transaction([
      this.prisma.client.lot.count({ where }),
      this.prisma.client.lot.findMany({ where, orderBy: [{ sortOrder: "asc" }], ...skipTake(q.page, q.pageSize), select: manageLotSelect }),
    ]);
    return toPage(
      rows.map((r) => this.mapper.lot(r)),
      total,
      q.page,
      q.pageSize,
    );
  }

  async get(house: HouseContext, auctionSlug: string, lotId: string): Promise<ManageLotDto> {
    const a = await this.auction(house, auctionSlug, false);
    const row = await this.prisma.client.lot.findFirst({ where: { id: lotId, auctionId: a.id, houseId: house.id }, select: manageLotSelect });
    if (!row) throw notFound("Lot");
    return this.mapper.lot(row);
  }

  async create(house: HouseContext, actor: Actor, auctionSlug: string, input: LotInputDto, requestId: string | null): Promise<ManageLotDto> {
    const a = await this.auction(house, auctionSlug, true);
    const lotNumber = normalizeLotNumber(input.lotNumber);
    if (!lotNumber) throw invalid("lotNumber", "INVALID_LOT_NUMBER");
    const low = big(input.estimateLowMinor) ?? null;
    const high = big(input.estimateHighMinor) ?? null;
    this.checkEstimates(low, high);
    const categoryId = await this.categoryId(input.categorySlug);
    await this.assertLotLimit(house.id, a.id, 1);
    const last = await this.prisma.client.lot.findFirst({ where: { auctionId: a.id }, orderBy: { sortOrder: "desc" }, select: { sortOrder: true } });
    try {
      const row = await this.prisma.client.lot.create({
        data: {
          houseId: house.id,
          auctionId: a.id,
          lotNumber,
          sortOrder: (last?.sortOrder ?? 0) + 10,
          title: input.title,
          subtitle: input.subtitle ?? null,
          description: input.description ?? null,
          conditionReport: input.conditionReport ?? null,
          provenance: input.provenance ?? null,
          tags: cleanTags(input.tags) ?? [],
          categoryId: categoryId ?? null,
          startingPriceMinor: BigInt(input.startingPriceMinor),
          estimateLowMinor: low,
          estimateHighMinor: high,
          reservePriceMinor: big(input.reservePriceMinor) ?? null,
          internalNotes: input.internalNotes ?? null,
          externalRef: input.externalRef ?? null,
          createdById: actor.userId,
          updatedById: actor.userId,
        },
        select: manageLotSelect,
      });
      await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "lot.created", targetType: "lot", targetId: row.id, requestId, metadata: { lotNumber } });
      return this.mapper.lot(row);
    } catch (error) {
      if ((error as { code?: string }).code === "P2002") throw conflict("LOT_NUMBER_TAKEN");
      throw error;
    }
  }

  async update(house: HouseContext, actor: Actor, auctionSlug: string, lotId: string, patch: LotPatchDto, requestId: string | null): Promise<ManageLotDto> {
    const a = await this.auction(house, auctionSlug, true);
    const lot = await this.lotInHouse(house, a.id, lotId);
    if (patch.expectedUpdatedAt && new Date(patch.expectedUpdatedAt).getTime() !== lot.updatedAt.getTime()) throw conflict("STALE_WRITE");

    let lotNumber: string | undefined;
    if (patch.lotNumber !== undefined) {
      lotNumber = normalizeLotNumber(patch.lotNumber) ?? undefined;
      if (!lotNumber) throw invalid("lotNumber", "INVALID_LOT_NUMBER");
      if (lotNumber !== lot.lotNumber && lot.publicationStatus === "PUBLISHED") throw conflict("PUBLISHED_LOT_NUMBER_LOCKED");
    }
    if (patch.publicationStatus === "DRAFT" && lot.publicationStatus === "PUBLISHED" && a.publicationStatus === "PUBLISHED") throw conflict("USE_WITHDRAW_FOR_PUBLISHED_LOTS");
    const low = patch.estimateLowMinor !== undefined ? (big(patch.estimateLowMinor) ?? null) : lot.estimateLowMinor;
    const high = patch.estimateHighMinor !== undefined ? (big(patch.estimateHighMinor) ?? null) : lot.estimateHighMinor;
    this.checkEstimates(low, high);
    const categoryId = await this.categoryId(patch.categorySlug);

    const data: Prisma.LotUncheckedUpdateInput = {
      ...(lotNumber !== undefined ? { lotNumber } : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.subtitle !== undefined ? { subtitle: patch.subtitle } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.conditionReport !== undefined ? { conditionReport: patch.conditionReport } : {}),
      ...(patch.provenance !== undefined ? { provenance: patch.provenance } : {}),
      ...(patch.tags !== undefined ? { tags: cleanTags(patch.tags) } : {}),
      ...(categoryId !== undefined ? { categoryId } : {}),
      ...(patch.startingPriceMinor !== undefined ? { startingPriceMinor: BigInt(patch.startingPriceMinor) } : {}),
      ...(patch.estimateLowMinor !== undefined ? { estimateLowMinor: low } : {}),
      ...(patch.estimateHighMinor !== undefined ? { estimateHighMinor: high } : {}),
      ...(patch.reservePriceMinor !== undefined ? { reservePriceMinor: big(patch.reservePriceMinor) } : {}),
      ...(patch.internalNotes !== undefined ? { internalNotes: patch.internalNotes } : {}),
      ...(patch.externalRef !== undefined ? { externalRef: patch.externalRef } : {}),
      ...(patch.publicationStatus !== undefined ? { publicationStatus: patch.publicationStatus, publishedAt: patch.publicationStatus === "PUBLISHED" ? new Date() : null } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      updatedById: actor.userId,
    };
    const touchesExecution = patch.status !== undefined || patch.startingPriceMinor !== undefined || patch.reservePriceMinor !== undefined;
    try {
      const row = await this.prisma.client.$transaction(async (tx) => {
        if (touchesExecution) {
          // Package 03: once the engine runs, status changes go through engine commands and the
          // opening/reserve prices are frozen as soon as anything was bid or instructed.
          const exec = await lockForCatalogEdit(tx, a.id, [lot.id]);
          const st = exec.lots.get(lot.id);
          if (patch.status !== undefined && (exec.runState !== "UPCOMING" || !["QUEUED", "WITHDRAWN"].includes(st?.status ?? lot.status))) throw conflict("USE_AUCTION_ENGINE");
          if ((patch.startingPriceMinor !== undefined || patch.reservePriceMinor !== undefined) && ((st?.sequence ?? 0n) > 0n || !["QUEUED", "PRE_BIDDING", "WITHDRAWN"].includes(st?.status ?? lot.status))) throw conflict("PRICING_LOCKED_AFTER_BIDDING_STARTED");
        }
        return tx.lot.update({ where: { id: lot.id }, data, select: manageLotSelect });
      });
      const fields = Object.keys(patch).filter((k) => k !== "expectedUpdatedAt");
      await this.audit.record({
        actorUserId: actor.userId,
        houseId: house.id,
        action: patch.publicationStatus ? `lot.${patch.publicationStatus === "PUBLISHED" ? "published" : "unpublished"}` : patch.status === "WITHDRAWN" ? "lot.withdrawn" : "lot.updated",
        targetType: "lot",
        targetId: lot.id,
        requestId,
        // Field names only — confidential values (reserve, notes) are never copied into the audit trail.
        metadata: { fields, wasPublished: lot.publicationStatus === "PUBLISHED" },
      });
      return this.mapper.lot(row);
    } catch (error) {
      if ((error as { code?: string }).code === "P2002") throw conflict("LOT_NUMBER_TAKEN");
      throw error;
    }
  }

  /** Copies a lot as a new DRAFT with the next free suffix (24 → 24A, 24B …). Images are shared. */
  async duplicate(house: HouseContext, actor: Actor, auctionSlug: string, lotId: string, requestId: string | null): Promise<ManageLotDto> {
    const a = await this.auction(house, auctionSlug, true);
    const src = await this.prisma.client.lot.findFirst({ where: { id: lotId, auctionId: a.id, houseId: house.id }, include: { images: { orderBy: { position: "asc" } } } });
    if (!src) throw notFound("Lot");
    const base = src.lotNumber.replace(/[A-Z]+$/, "");
    const taken = new Set((await this.prisma.client.lot.findMany({ where: { auctionId: a.id, lotNumber: { startsWith: base } }, select: { lotNumber: true } })).map((l) => l.lotNumber));
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const candidates = [...letters].map((l) => base + l).concat([...letters].flatMap((x) => [...letters].map((y) => base + x + y)));
    const lotNumber = candidates.find((c) => !taken.has(c) && c.length <= 8);
    if (!lotNumber) throw conflict("NO_FREE_LOT_NUMBER");
    await this.assertLotLimit(house.id, a.id, 1);
    const row = await this.prisma.client.$transaction(async (tx) => {
      // Insert right after the source in catalogue order.
      await tx.lot.updateMany({ where: { auctionId: a.id, sortOrder: { gt: src.sortOrder } }, data: { sortOrder: { increment: 1_000_000 } } });
      const created = await tx.lot.create({
        data: {
          houseId: house.id,
          auctionId: a.id,
          lotNumber,
          sortOrder: src.sortOrder + 5,
          title: src.title,
          subtitle: src.subtitle,
          description: src.description,
          conditionReport: src.conditionReport,
          provenance: src.provenance,
          tags: src.tags,
          categoryId: src.categoryId,
          startingPriceMinor: src.startingPriceMinor,
          estimateLowMinor: src.estimateLowMinor,
          estimateHighMinor: src.estimateHighMinor,
          reservePriceMinor: src.reservePriceMinor,
          internalNotes: src.internalNotes,
          externalRef: null,
          createdById: actor.userId,
          updatedById: actor.userId,
        },
        select: { id: true },
      });
      for (const img of src.images) {
        await tx.lotImage.create({ data: { houseId: house.id, lotId: created.id, assetId: img.assetId, position: img.position, storageKey: img.storageKey, thumbKey: img.thumbKey, width: img.width, height: img.height, altText: img.altText } });
      }
      await this.normalizeOrder(tx, a.id);
      await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "lot.duplicated", targetType: "lot", targetId: created.id, requestId, metadata: { from: src.lotNumber, lotNumber } }, tx);
      return tx.lot.findUniqueOrThrow({ where: { id: created.id }, select: manageLotSelect });
    });
    return this.mapper.lot(row);
  }

  async remove(house: HouseContext, actor: Actor, auctionSlug: string, lotId: string, requestId: string | null): Promise<void> {
    const a = await this.auction(house, auctionSlug, true);
    const lot = await this.lotInHouse(house, a.id, lotId);
    if (lot.publicationStatus === "PUBLISHED") throw conflict("PUBLISHED_LOT_PROTECTED");
    await this.prisma.client.$transaction(async (tx) => {
      await tx.lot.delete({ where: { id: lot.id } });
      await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "lot.deleted", targetType: "lot", targetId: lot.id, requestId, metadata: { lotNumber: lot.lotNumber } }, tx);
    });
  }

  /** Full catalogue order (every lot id of the auction exactly once). */
  async reorder(house: HouseContext, actor: Actor, auctionSlug: string, ids: string[], requestId: string | null): Promise<void> {
    const a = await this.auction(house, auctionSlug, true);
    await this.prisma.client.$transaction(async (tx) => {
      const lots = await tx.lot.findMany({ where: { auctionId: a.id, houseId: house.id }, select: { id: true } });
      const current = new Set(lots.map((l) => l.id));
      if (ids.length !== current.size || new Set(ids).size !== ids.length || !ids.every((id) => current.has(id))) throw invalid("ids", "MUST_LIST_ALL_LOTS");
      await tx.lot.updateMany({ where: { auctionId: a.id }, data: { sortOrder: { increment: 1_000_000 } } });
      for (const [i, id] of ids.entries()) await tx.lot.update({ where: { id }, data: { sortOrder: (i + 1) * 10 } });
      await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "lot.reordered", targetType: "auction", targetId: a.id, requestId, metadata: { count: ids.length } }, tx);
    });
  }

  private async normalizeOrder(tx: Prisma.TransactionClient, auctionId: string): Promise<void> {
    const lots = await tx.lot.findMany({ where: { auctionId }, orderBy: { sortOrder: "asc" }, select: { id: true } });
    await tx.lot.updateMany({ where: { auctionId }, data: { sortOrder: { increment: 2_000_000 } } });
    for (const [i, l] of lots.entries()) await tx.lot.update({ where: { id: l.id }, data: { sortOrder: (i + 1) * 10 } });
  }

  async bulk(house: HouseContext, actor: Actor, auctionSlug: string, op: BulkLotDto, requestId: string | null): Promise<BulkResultDto> {
    const a = await this.auction(house, auctionSlug, true);
    const categoryId = op.action === "set_category" ? await this.categoryId(op.categorySlug ?? null) : undefined;
    return this.prisma.client.$transaction(async (tx) => {
      const lots = await tx.lot.findMany({ where: { id: { in: op.lotIds }, auctionId: a.id, houseId: house.id }, select: { id: true, publicationStatus: true, status: true } });
      const found = new Set(lots.map((l) => l.id));
      const result: BulkResultDto = { updated: 0, skipped: op.lotIds.filter((id) => !found.has(id)).map((lotId) => ({ lotId, reason: "NOT_FOUND" })) };
      const ok: string[] = [];
      // Withdrawals take the engine's locks; once the engine runs they must use engine commands.
      const exec = op.action === "withdraw" ? await lockForCatalogEdit(tx, a.id, lots.map((l) => l.id)) : null;
      for (const l of lots) {
        if (exec && (exec.runState !== "UPCOMING" || exec.lots.get(l.id)?.status !== "QUEUED")) {
          result.skipped.push({ lotId: l.id, reason: "USE_AUCTION_ENGINE" });
          continue;
        }
        if (op.action === "delete" && l.publicationStatus === "PUBLISHED") result.skipped.push({ lotId: l.id, reason: "PUBLISHED_LOT_PROTECTED" });
        else if (op.action === "unpublish" && l.publicationStatus === "PUBLISHED" && a.publicationStatus === "PUBLISHED") result.skipped.push({ lotId: l.id, reason: "USE_WITHDRAW_FOR_PUBLISHED_LOTS" });
        else if (op.action === "publish" && l.status === "WITHDRAWN") result.skipped.push({ lotId: l.id, reason: "WITHDRAWN" });
        else ok.push(l.id);
      }
      const where = { id: { in: ok } };
      if (ok.length) {
        if (op.action === "set_category") result.updated = (await tx.lot.updateMany({ where, data: { categoryId: categoryId ?? null, updatedById: actor.userId } })).count;
        if (op.action === "publish") result.updated = (await tx.lot.updateMany({ where: { ...where, publicationStatus: "DRAFT" }, data: { publicationStatus: "PUBLISHED", publishedAt: new Date(), updatedById: actor.userId } })).count;
        if (op.action === "unpublish") result.updated = (await tx.lot.updateMany({ where, data: { publicationStatus: "DRAFT", publishedAt: null, updatedById: actor.userId } })).count;
        if (op.action === "withdraw") result.updated = (await tx.lot.updateMany({ where, data: { status: "WITHDRAWN", updatedById: actor.userId } })).count;
        if (op.action === "delete") result.updated = (await tx.lot.deleteMany({ where: { ...where, publicationStatus: "DRAFT" } })).count;
      }
      await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: `lot.bulk_${op.action}`, targetType: "auction", targetId: a.id, requestId, metadata: { requested: op.lotIds.length, updated: result.updated, skipped: result.skipped.length } }, tx);
      return result;
    });
  }

  /* images */

  async attachImage(house: HouseContext, actor: Actor, auctionSlug: string, lotId: string, assetId: string, requestId: string | null): Promise<ManageLotDto> {
    const a = await this.auction(house, auctionSlug, true);
    await this.lotInHouse(house, a.id, lotId);
    await this.media.attach(house, lotId, assetId);
    await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "lot.image_attached", targetType: "lot", targetId: lotId, requestId, metadata: { assetId } });
    return this.get(house, auctionSlug, lotId);
  }

  async detachImage(house: HouseContext, actor: Actor, auctionSlug: string, lotId: string, imageId: string, requestId: string | null): Promise<ManageLotDto> {
    const a = await this.auction(house, auctionSlug, true);
    await this.lotInHouse(house, a.id, lotId);
    await this.media.detach(house, lotId, imageId);
    await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "lot.image_detached", targetType: "lot", targetId: lotId, requestId });
    return this.get(house, auctionSlug, lotId);
  }

  async reorderImages(house: HouseContext, actor: Actor, auctionSlug: string, lotId: string, imageIds: string[], requestId: string | null): Promise<ManageLotDto> {
    const a = await this.auction(house, auctionSlug, true);
    await this.lotInHouse(house, a.id, lotId);
    await this.media.reorder(house, lotId, imageIds);
    await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "lot.images_reordered", targetType: "lot", targetId: lotId, requestId });
    return this.get(house, auctionSlug, lotId);
  }
}
