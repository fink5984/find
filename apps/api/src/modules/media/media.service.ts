import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Inject, Injectable } from "@nestjs/common";
import { MEDIA_LIMITS, normalizeLotNumber, type MatchResultDto, type MediaAssetDto, type PageDto, type UploadSlotDto } from "@find/contracts";
import { type Prisma } from "@find/db";
import { displayKeyFor, renderDerivatives, thumbKeyFor } from "./image-derivatives.js";
import yauzl from "yauzl";
import { conflict, invalid, notFound } from "../../common/errors.js";
import { JsonLogger } from "../../common/logger.js";
import { skipTake, toPage } from "../../common/pagination.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import type { Actor, HouseContext } from "../identity/guards.js";
import { MediaUrlService } from "./media-url.service.js";
import { STORAGE, type StorageDriver } from "./storage.js";

const UPLOAD_TTL_SECONDS = 15 * 60;
const ZIP_CONTENT_TYPES = new Set(["application/zip", "application/x-zip-compressed"]);
/** Reject zip entries that inflate more than this ratio (zip-bomb guard). */
const MAX_COMPRESSION_RATIO = 100;

/** "24A_2.jpg" → { lotNumber: "24A", sequence: 2 }; "IMG_1234.jpg" → null. */
export function lotNumberFromFilename(filename: string): { lotNumber: string; sequence: number } | null {
  const base = path.basename(filename).replace(/\.[A-Za-z0-9]{2,5}$/, "").trim();
  const m = /^(?:lot|פריט)?[\s_-]*0*(\d{1,6}[a-z]{0,2})(?:[\s_.-]*\(?(\d{1,3})\)?)?$/i.exec(base);
  if (!m?.[1]) return null;
  const lotNumber = normalizeLotNumber(m[1]);
  return lotNumber ? { lotNumber, sequence: m[2] ? Number(m[2]) : 0 } : null;
}

function safeFilename(name: string): string {
  const base = path.basename(name).normalize("NFKC");
  const cleaned = base.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+/, "").slice(-120);
  return cleaned || "file";
}

const assetSelect = {
  id: true,
  status: true,
  originalFilename: true,
  contentType: true,
  byteSize: true,
  width: true,
  height: true,
  displayKey: true,
  thumbKey: true,
  rejectReason: true,
  createdAt: true,
  lotImages: { select: { lot: { select: { lotNumber: true, auction: { select: { slug: true } } } } } },
} as const satisfies Prisma.MediaAssetSelect;

type AssetRow = Prisma.MediaAssetGetPayload<{ select: typeof assetSelect }>;

@Injectable()
export class MediaService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE) readonly storage: StorageDriver,
    private readonly urls: MediaUrlService,
    private readonly audit: AuditService,
    private readonly logger: JsonLogger,
  ) {}

  toDto(row: AssetRow): MediaAssetDto {
    return {
      id: row.id,
      status: row.status,
      originalFilename: row.originalFilename,
      contentType: row.contentType,
      byteSize: row.byteSize,
      width: row.width,
      height: row.height,
      thumbnailUrl: row.status === "READY" && row.thumbKey ? this.urls.url(row.thumbKey) : null,
      displayUrl: row.status === "READY" && row.displayKey ? this.urls.url(row.displayKey) : null,
      rejectReason: row.rejectReason,
      usedBy: row.lotImages.map((li) => ({ auctionSlug: li.lot.auction.slug, lotNumber: li.lot.lotNumber })),
      suggestedLotNumber: lotNumberFromFilename(row.originalFilename)?.lotNumber ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  /* ---------------------------------------------------------------- */
  /* Upload slots                                                      */
  /* ---------------------------------------------------------------- */

  async createSlot(house: HouseContext, actor: Actor, input: { filename: string; contentType: string; byteSize: number; kind: "image" | "zip" }): Promise<UploadSlotDto> {
    const zip = input.kind === "zip";
    if (zip ? !ZIP_CONTENT_TYPES.has(input.contentType) : !(MEDIA_LIMITS.acceptedImageTypes as readonly string[]).includes(input.contentType)) {
      throw invalid("contentType", "UNSUPPORTED_TYPE");
    }
    const max = zip ? MEDIA_LIMITS.maxZipBytes : MEDIA_LIMITS.maxImageBytes;
    if (!Number.isInteger(input.byteSize) || input.byteSize <= 0 || input.byteSize > max) throw invalid("byteSize", "FILE_TOO_LARGE");

    const created = await this.prisma.client.mediaAsset.create({
      data: {
        houseId: house.id,
        uploadedById: actor.userId,
        originalFilename: input.filename.slice(0, 255),
        contentType: input.contentType,
        byteSize: input.byteSize,
        originalKey: "pending",
      },
      select: { id: true },
    });
    const originalKey = zip ? `incoming/${house.id}/${created.id}.zip` : `originals/${house.id}/${created.id}/${safeFilename(input.filename)}`;
    const row = await this.prisma.client.mediaAsset.update({ where: { id: created.id }, data: { originalKey }, select: assetSelect });
    const upload = await this.storage.createUploadTarget(created.id, originalKey, input.contentType, UPLOAD_TTL_SECONDS);
    return { asset: this.toDto(row), upload: { ...upload, expiresAt: upload.expiresAt.toISOString() } };
  }

  /** Lookup used by the local-upload endpoint (the signature authorises the write). */
  async pendingUploadKey(assetId: string): Promise<{ originalKey: string; byteSize: number; contentType: string } | null> {
    if (!/^[0-9a-f-]{36}$/.test(assetId)) return null;
    return this.prisma.client.mediaAsset.findFirst({ where: { id: assetId, status: "PENDING" }, select: { originalKey: true, byteSize: true, contentType: true } });
  }

  /* ---------------------------------------------------------------- */
  /* Processing                                                        */
  /* ---------------------------------------------------------------- */

  /** Validates the uploaded bytes and produces public derivatives. Idempotent for READY assets. */
  async complete(house: HouseContext, actor: Actor, assetId: string, requestId: string | null): Promise<MediaAssetDto> {
    const asset = await this.prisma.client.mediaAsset.findFirst({ where: { id: assetId, houseId: house.id } });
    if (!asset || asset.status === "DELETED") throw notFound("Media asset");
    if (asset.status !== "PENDING") return this.get(house, assetId);
    if (ZIP_CONTENT_TYPES.has(asset.contentType)) throw invalid("assetId", "USE_ZIP_EXTRACT");

    const size = await this.storage.size(asset.originalKey, "private");
    if (size === null) throw conflict("UPLOAD_NOT_RECEIVED");
    if (size > MEDIA_LIMITS.maxImageBytes) {
      await this.reject(asset.id, "FILE_TOO_LARGE");
    } else {
      const original = await this.storage.read(asset.originalKey, "private");
      await this.processImage(house.id, asset.id, original);
    }
    await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "media.uploaded", targetType: "media_asset", targetId: asset.id, requestId });
    return this.get(house, assetId);
  }

  /**
   * Phase 04.5: server-side ingestion of one image of a house (logo / cover uploaded through the
   * API as multipart). Same validation and derivatives as direct uploads; the asset belongs to
   * the house (tenant-owned). Returns the asset, READY or REJECTED with a reason.
   */
  async ingestImage(houseId: string, uploadedById: string, file: { originalname: string; buffer: Buffer; size: number; mimetype?: string }): Promise<{ id: string; status: "READY" | "REJECTED"; rejectReason: string | null; displayKey: string | null }> {
    if (!file?.buffer?.length) throw invalid("file", "REQUIRED");
    if (file.size > MEDIA_LIMITS.maxImageBytes) throw invalid("file", "FILE_TOO_LARGE");
    const created = await this.prisma.client.mediaAsset.create({
      data: { houseId, uploadedById, originalFilename: file.originalname.slice(0, 255), contentType: (file.mimetype ?? "application/octet-stream").slice(0, 100), byteSize: file.size, originalKey: "pending" },
      select: { id: true },
    });
    const originalKey = `originals/${houseId}/${created.id}/${safeFilename(file.originalname)}`;
    await this.storage.write(originalKey, "private", file.buffer, file.mimetype ?? "application/octet-stream");
    await this.prisma.client.mediaAsset.update({ where: { id: created.id }, data: { originalKey } });
    await this.processImage(houseId, created.id, file.buffer);
    const row = await this.prisma.client.mediaAsset.findUniqueOrThrow({ where: { id: created.id }, select: { id: true, status: true, rejectReason: true, displayKey: true } });
    return { id: row.id, status: row.status === "READY" ? "READY" : "REJECTED", rejectReason: row.rejectReason, displayKey: row.displayKey };
  }

  private async reject(assetId: string, reason: string): Promise<void> {
    await this.prisma.client.mediaAsset.update({ where: { id: assetId }, data: { status: "REJECTED", rejectReason: reason, processedAt: new Date() } });
  }

  private async processImage(houseId: string, assetId: string, original: Buffer): Promise<void> {
    const rendered = await renderDerivatives(original);
    if (!rendered.ok) return this.reject(assetId, rendered.reason);
    try {
      const displayKey = displayKeyFor(houseId, assetId);
      const thumbKey = thumbKeyFor(houseId, assetId);
      await this.storage.write(displayKey, "public", rendered.display.data, "image/webp");
      await this.storage.write(thumbKey, "public", rendered.thumb, "image/webp");
      await this.prisma.client.mediaAsset.update({
        where: { id: assetId },
        data: {
          status: "READY",
          displayKey,
          thumbKey,
          width: rendered.display.width,
          height: rendered.display.height,
          sha256: rendered.sha256,
          processedAt: new Date(),
        },
      });
    } catch (error) {
      this.logger.event("warn", "media_processing_failed", { assetId, error: error instanceof Error ? error.message : String(error) });
      await this.reject(assetId, "PROCESSING_FAILED");
    }
  }

  /* ---------------------------------------------------------------- */
  /* ZIP ingestion                                                     */
  /* ---------------------------------------------------------------- */

  async extractZip(house: HouseContext, actor: Actor, zipAssetId: string, requestId: string | null): Promise<{ created: MediaAssetDto[]; skipped: { name: string; reason: string }[] }> {
    const zipAsset = await this.prisma.client.mediaAsset.findFirst({ where: { id: zipAssetId, houseId: house.id, status: "PENDING" } });
    if (!zipAsset || !ZIP_CONTENT_TYPES.has(zipAsset.contentType)) throw notFound("ZIP upload");
    const size = await this.storage.size(zipAsset.originalKey, "private");
    if (size === null) throw conflict("UPLOAD_NOT_RECEIVED");
    if (size > MEDIA_LIMITS.maxZipBytes) throw invalid("file", "FILE_TOO_LARGE");

    const dir = await mkdtemp(path.join(os.tmpdir(), "find-zip-"));
    const file = path.join(dir, "upload.zip");
    const createdIds: string[] = [];
    const skipped: { name: string; reason: string }[] = [];
    try {
      await this.storage.downloadToFile(zipAsset.originalKey, "private", file);
      const entries = await readZipImages(file, skipped);
      for (const entry of entries) {
        const row = await this.prisma.client.mediaAsset.create({
          data: { houseId: house.id, uploadedById: actor.userId, originalFilename: entry.name.slice(0, 255), contentType: entry.contentType, byteSize: entry.data.length, originalKey: "pending" },
          select: { id: true },
        });
        const key = `originals/${house.id}/${row.id}/${safeFilename(entry.name)}`;
        await this.storage.write(key, "private", entry.data, entry.contentType);
        await this.prisma.client.mediaAsset.update({ where: { id: row.id }, data: { originalKey: key } });
        await this.processImage(house.id, row.id, entry.data);
        createdIds.push(row.id);
      }
    } catch (error) {
      if (error instanceof ZipRejected) throw invalid("file", error.message);
      throw error;
    } finally {
      await rm(dir, { recursive: true, force: true });
      await this.storage.remove(zipAsset.originalKey, "private").catch(() => undefined);
      await this.prisma.client.mediaAsset.update({ where: { id: zipAsset.id }, data: { status: "DELETED", processedAt: new Date() } });
    }
    await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "media.zip_extracted", targetType: "media_asset", targetId: zipAsset.id, requestId, metadata: { images: createdIds.length, skipped: skipped.length } });
    const rows = await this.prisma.client.mediaAsset.findMany({ where: { id: { in: createdIds } }, select: assetSelect, orderBy: { originalFilename: "asc" } });
    return { created: rows.map((r) => this.toDto(r)), skipped };
  }

  /* ---------------------------------------------------------------- */
  /* Library                                                           */
  /* ---------------------------------------------------------------- */

  async get(house: HouseContext, assetId: string): Promise<MediaAssetDto> {
    const row = await this.prisma.client.mediaAsset.findFirst({ where: { id: assetId, houseId: house.id, status: { not: "DELETED" } }, select: assetSelect });
    if (!row) throw notFound("Media asset");
    return this.toDto(row);
  }

  async list(house: HouseContext, q: { unattached?: boolean; status?: "READY" | "REJECTED" | "PENDING"; page: number; pageSize: number }): Promise<PageDto<MediaAssetDto>> {
    const where: Prisma.MediaAssetWhereInput = {
      houseId: house.id,
      status: q.status ?? { in: ["READY", "REJECTED", "PENDING"] },
      contentType: { notIn: [...ZIP_CONTENT_TYPES] },
      ...(q.unattached ? { lotImages: { none: {} }, coverAuctions: { none: {} } } : {}),
    };
    const [total, rows] = await this.prisma.client.$transaction([
      this.prisma.client.mediaAsset.count({ where }),
      this.prisma.client.mediaAsset.findMany({ where, select: assetSelect, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...skipTake(q.page, q.pageSize) }),
    ]);
    return toPage(
      rows.map((r) => this.toDto(r)),
      total,
      q.page,
      q.pageSize,
    );
  }

  /** Deletes an unused asset (objects + row marked DELETED). */
  async remove(house: HouseContext, actor: Actor, assetId: string, requestId: string | null): Promise<void> {
    const asset = await this.prisma.client.mediaAsset.findFirst({
      where: { id: assetId, houseId: house.id, status: { not: "DELETED" } },
      select: { id: true, originalKey: true, displayKey: true, thumbKey: true, _count: { select: { lotImages: true, coverAuctions: true, logoHouses: true, coverHouses: true } } },
    });
    if (!asset) throw notFound("Media asset");
    if (asset._count.lotImages > 0 || asset._count.coverAuctions > 0 || asset._count.logoHouses > 0 || asset._count.coverHouses > 0) throw conflict("ASSET_IN_USE");
    await this.deleteObjects(asset);
    await this.prisma.client.mediaAsset.update({ where: { id: asset.id }, data: { status: "DELETED" } });
    await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "media.deleted", targetType: "media_asset", targetId: asset.id, requestId });
  }

  private async deleteObjects(asset: { originalKey: string; displayKey: string | null; thumbKey: string | null }): Promise<void> {
    if (asset.originalKey !== "pending") await this.storage.remove(asset.originalKey, "private").catch(() => undefined);
    if (asset.displayKey) await this.storage.remove(asset.displayKey, "public").catch(() => undefined);
    if (asset.thumbKey) await this.storage.remove(asset.thumbKey, "public").catch(() => undefined);
  }

  /* ---------------------------------------------------------------- */
  /* Lot images                                                        */
  /* ---------------------------------------------------------------- */

  /** Appends an asset to a lot. Both must belong to the house; the asset must be validated. */
  async attach(house: HouseContext, lotId: string, assetId: string, tx?: Prisma.TransactionClient): Promise<void> {
    const db = tx ?? this.prisma.client;
    const [lot, asset] = await Promise.all([
      db.lot.findFirst({ where: { id: lotId, houseId: house.id }, select: { id: true, title: true, _count: { select: { images: true } } } }),
      db.mediaAsset.findFirst({ where: { id: assetId, houseId: house.id }, select: { id: true, status: true, displayKey: true, thumbKey: true, width: true, height: true } }),
    ]);
    if (!lot) throw notFound("Lot");
    if (!asset || asset.status !== "READY" || !asset.displayKey || !asset.width || !asset.height) throw invalid("assetId", "ASSET_NOT_READY");
    if (lot._count.images >= MEDIA_LIMITS.maxImagesPerLot) throw conflict("TOO_MANY_IMAGES");
    const existing = await db.lotImage.findFirst({ where: { lotId, assetId }, select: { id: true } });
    if (existing) return;
    const last = await db.lotImage.findFirst({ where: { lotId }, orderBy: { position: "desc" }, select: { position: true } });
    await db.lotImage.create({
      data: { houseId: house.id, lotId, assetId, position: (last?.position ?? -1) + 1, storageKey: asset.displayKey, thumbKey: asset.thumbKey, width: asset.width, height: asset.height, altText: lot.title },
    });
  }

  async detach(house: HouseContext, lotId: string, imageId: string): Promise<void> {
    await this.prisma.client.$transaction(async (tx) => {
      const image = await tx.lotImage.findFirst({ where: { id: imageId, lotId, houseId: house.id }, select: { id: true } });
      if (!image) throw notFound("Image");
      await tx.lotImage.delete({ where: { id: image.id } });
      await this.renumber(tx, lotId, null);
    });
  }

  /** Sets image order (first = primary). `imageIds` must be exactly the lot's images. */
  async reorder(house: HouseContext, lotId: string, imageIds: string[]): Promise<void> {
    await this.prisma.client.$transaction(async (tx) => {
      const images = await tx.lotImage.findMany({ where: { lotId, houseId: house.id }, select: { id: true } });
      const current = new Set(images.map((i) => i.id));
      if (imageIds.length !== current.size || new Set(imageIds).size !== imageIds.length || !imageIds.every((id) => current.has(id))) {
        throw invalid("imageIds", "MUST_LIST_ALL_IMAGES");
      }
      await this.renumber(tx, lotId, imageIds);
    });
  }

  /** Rewrites positions 0..n-1 (via a temporary offset to respect the unique constraint). */
  private async renumber(tx: Prisma.TransactionClient, lotId: string, order: string[] | null): Promise<void> {
    const images = await tx.lotImage.findMany({ where: { lotId }, orderBy: { position: "asc" }, select: { id: true } });
    const ids = order ?? images.map((i) => i.id);
    for (const [i, id] of ids.entries()) await tx.lotImage.update({ where: { id }, data: { position: 10_000 + i } });
    for (const [i, id] of ids.entries()) await tx.lotImage.update({ where: { id }, data: { position: i } });
  }

  /**
   * Attaches READY, unattached assets to the auction's lots by filename ("24A_2.jpg" → lot 24A,
   * image 2). Never overwrites: assets already on a lot are left alone.
   */
  async autoMatch(house: HouseContext, actor: Actor, auctionId: string, assetIds: string[] | undefined, requestId: string | null): Promise<MatchResultDto> {
    const assets = await this.prisma.client.mediaAsset.findMany({
      where: { houseId: house.id, status: "READY", lotImages: { none: {} }, coverAuctions: { none: {} }, logoHouses: { none: {} }, coverHouses: { none: {} }, ...(assetIds ? { id: { in: assetIds } } : {}) },
      select: { id: true, originalFilename: true },
    });
    const lots = await this.prisma.client.lot.findMany({ where: { auctionId, houseId: house.id }, select: { id: true, lotNumber: true } });
    const lotByNumber = new Map(lots.map((l) => [l.lotNumber, l.id]));
    const result: MatchResultDto = { matched: [], unmatched: [] };
    const parsed = assets
      .map((a) => ({ asset: a, parsed: lotNumberFromFilename(a.originalFilename) }))
      .sort((a, b) => (a.parsed?.sequence ?? 0) - (b.parsed?.sequence ?? 0) || a.asset.originalFilename.localeCompare(b.asset.originalFilename));
    for (const { asset, parsed: p } of parsed) {
      if (!p) {
        result.unmatched.push({ assetId: asset.id, filename: asset.originalFilename, reason: "NO_LOT_NUMBER_IN_FILENAME" });
        continue;
      }
      const lotId = lotByNumber.get(p.lotNumber);
      if (!lotId) {
        result.unmatched.push({ assetId: asset.id, filename: asset.originalFilename, reason: "LOT_NOT_FOUND" });
        continue;
      }
      try {
        await this.attach(house, lotId, asset.id);
        const img = await this.prisma.client.lotImage.findFirst({ where: { lotId, assetId: asset.id }, select: { position: true } });
        result.matched.push({ assetId: asset.id, lotNumber: p.lotNumber, position: img?.position ?? 0 });
      } catch {
        result.unmatched.push({ assetId: asset.id, filename: asset.originalFilename, reason: "ATTACH_FAILED" });
      }
    }
    await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "media.auto_matched", targetType: "auction", targetId: auctionId, requestId, metadata: { matched: result.matched.length, unmatched: result.unmatched.length } });
    return result;
  }

  /* ---------------------------------------------------------------- */
  /* Cleanup job                                                       */
  /* ---------------------------------------------------------------- */

  /**
   * Safe orphan cleanup. Removes only assets that nothing references:
   *  - PENDING uploads never completed after 24 h,
   *  - REJECTED files after 7 days,
   *  - READY assets attached to no lot / cover after 30 days.
   */
  async cleanup(now = new Date()): Promise<{ removed: number }> {
    const day = 24 * 60 * 60_000;
    const candidates = await this.prisma.client.mediaAsset.findMany({
      where: {
        lotImages: { none: {} },
        coverAuctions: { none: {} }, logoHouses: { none: {} }, coverHouses: { none: {} },
        OR: [
          { status: "PENDING", createdAt: { lt: new Date(now.getTime() - day) } },
          { status: "REJECTED", updatedAt: { lt: new Date(now.getTime() - 7 * day) } },
          { status: "READY", updatedAt: { lt: new Date(now.getTime() - 30 * day) } },
        ],
      },
      select: { id: true, originalKey: true, displayKey: true, thumbKey: true },
      take: 500,
    });
    for (const asset of candidates) {
      // Re-check references inside the update to avoid racing with a concurrent attach.
      const updated = await this.prisma.client.mediaAsset.updateMany({
        where: { id: asset.id, lotImages: { none: {} }, coverAuctions: { none: {} }, logoHouses: { none: {} }, coverHouses: { none: {} }, status: { not: "DELETED" } },
        data: { status: "DELETED" },
      });
      if (updated.count === 1) await this.deleteObjects(asset);
    }
    if (candidates.length) this.logger.event("info", "media_cleanup", { removed: candidates.length });
    return { removed: candidates.length };
  }
}

/* ------------------------------------------------------------------ */
/* ZIP reading with limits                                             */
/* ------------------------------------------------------------------ */

class ZipRejected extends Error {}

const EXT_TYPES: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };

function readZipImages(file: string, skipped: { name: string; reason: string }[]): Promise<{ name: string; contentType: string; data: Buffer }[]> {
  return new Promise((resolve, reject) => {
    // decodeStrings:false → raw names, so one hostile entry (e.g. "../x") is skipped by our own
    // checks below instead of aborting the whole archive. Names are never used as file paths.
    yauzl.open(file, { lazyEntries: true, validateEntrySizes: true, decodeStrings: false }, (openErr, zip) => {
      if (openErr || !zip) return reject(new ZipRejected("MALFORMED_ZIP"));
      const out: { name: string; contentType: string; data: Buffer }[] = [];
      let entries = 0;
      let totalBytes = 0;
      zip.on("error", () => reject(new ZipRejected("MALFORMED_ZIP")));
      zip.on("end", () => resolve(out));
      zip.on("entry", (entry: yauzl.Entry) => {
        entries++;
        const raw = entry.fileName as unknown as Buffer;
        // General-purpose flag bit 11 = UTF-8 names; otherwise treat as Latin-1 (CP437 approximation).
        const name = (entry.generalPurposeBitFlag & 0x800 ? raw.toString("utf8") : raw.toString("latin1")).replaceAll("\\", "/");
        if (entries > MEDIA_LIMITS.maxZipEntries) {
          zip.close();
          return reject(new ZipRejected("TOO_MANY_ENTRIES"));
        }
        // Path traversal / absolute paths are reported first; directories and hidden/system
        // files (e.g. __MACOSX, .DS_Store) are silently ignored.
        if (name.split("/").includes("..") || name.startsWith("/") || /^[A-Za-z]:/.test(name)) {
          skipped.push({ name, reason: "UNSAFE_PATH" });
          return zip.readEntry();
        }
        if (name.endsWith("/") || /(^|\/)(__MACOSX|\.)/.test(name)) return zip.readEntry();
        const contentType = EXT_TYPES[path.extname(name).toLowerCase()];
        if (!contentType) {
          skipped.push({ name, reason: "UNSUPPORTED_TYPE" });
          return zip.readEntry();
        }
        if (entry.uncompressedSize > MEDIA_LIMITS.maxImageBytes) {
          skipped.push({ name, reason: "FILE_TOO_LARGE" });
          return zip.readEntry();
        }
        if (entry.compressedSize > 0 && entry.uncompressedSize / entry.compressedSize > MAX_COMPRESSION_RATIO) {
          skipped.push({ name, reason: "SUSPICIOUS_COMPRESSION" });
          return zip.readEntry();
        }
        totalBytes += entry.uncompressedSize;
        if (totalBytes > MEDIA_LIMITS.maxZipUncompressedBytes) {
          zip.close();
          return reject(new ZipRejected("ZIP_TOO_LARGE"));
        }
        zip.openReadStream(entry, (streamErr, stream) => {
          if (streamErr || !stream) {
            skipped.push({ name, reason: "UNREADABLE" });
            return zip.readEntry();
          }
          const chunks: Buffer[] = [];
          let read = 0;
          stream.on("data", (c: Buffer) => {
            read += c.length;
            if (read > MEDIA_LIMITS.maxImageBytes) stream.destroy(new Error("too large"));
            else chunks.push(c);
          });
          stream.on("error", () => {
            skipped.push({ name, reason: "UNREADABLE" });
            zip.readEntry();
          });
          stream.on("end", () => {
            out.push({ name: path.basename(name), contentType, data: Buffer.concat(chunks) });
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}
