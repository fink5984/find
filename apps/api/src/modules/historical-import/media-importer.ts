/**
 * Copies authorized source images into FIND object storage through the existing storage driver
 * (R2/S3 or local): original → PRIVATE `originals/…`, validated WebP display + thumbnail →
 * PUBLIC `u/…`. Records are never left pointing at external URLs.
 *
 * De-duplication: one media_asset per (house, source URL) — unique index — and a byte-identical
 * image (same SHA-256) already stored in the house is reused instead of stored again.
 * Failures are per image: they are reported and never stop the rest of the catalogue.
 */
import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@find/db";
import type { StorageDriver } from "../media/storage.js";
import { CONTENT_TYPE_BY_FORMAT, displayKeyFor, EXTENSION_BY_FORMAT, IMPORT_IMAGE_FORMATS, renderDerivatives, thumbKeyFor } from "../media/image-derivatives.js";
import { markImagesSynced } from "./persist.js";
import { sleep } from "./safe-http.js";
import type { ImportIssue, NormalizedImage } from "./types.js";

export type ImageFetcher = (url: string) => Promise<Buffer>;

export interface MediaStats {
  imported: number;
  reused: number;
  failed: number;
  bytesStored: number;
}

interface ReadyAsset {
  id: string;
  displayKey: string;
  thumbKey: string;
  width: number;
  height: number;
}

/** Bounded concurrency shared by all lots of a run. */
export class Semaphore {
  private active = 0;
  private readonly queue: (() => void)[] = [];
  constructor(private readonly limit: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) await new Promise<void>((r) => this.queue.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }
}

const READY_SELECT = { id: true, status: true, displayKey: true, thumbKey: true, width: true, height: true } as const;

function asReady(row: { id: string; status: string; displayKey: string | null; thumbKey: string | null; width: number | null; height: number | null } | null): ReadyAsset | null {
  if (!row || row.status !== "READY" || !row.displayKey || !row.thumbKey || !row.width || !row.height) return null;
  return { id: row.id, displayKey: row.displayKey, thumbKey: row.thumbKey, width: row.width, height: row.height };
}

export class HistoricalMediaImporter {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly storage: StorageDriver,
    private readonly fetchImage: ImageFetcher,
    private readonly semaphore: Semaphore,
    private readonly batchId: string,
  ) {}

  /** Imports (or reuses) every image of one lot and rewrites its lot_image rows in source order. */
  async syncLot(houseId: string, lot: { id: string; ref: string; altText: string }, images: NormalizedImage[], stats: MediaStats, issues: ImportIssue[]): Promise<void> {
    const assets = await Promise.all(images.map((img) => this.semaphore.run(() => this.ensureAsset(houseId, img, `${lot.ref}#${img.position}`, stats, issues))));
    const ordered: ReadyAsset[] = [];
    const seen = new Set<string>();
    for (const a of assets) {
      if (!a) continue;
      if (seen.has(a.id)) {
        stats.reused++;
        continue; // identical image twice in one lot: shown once
      }
      seen.add(a.id);
      ordered.push(a);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.lotImage.deleteMany({ where: { lotId: lot.id } });
      if (ordered.length) {
        await tx.lotImage.createMany({
          data: ordered.map((a, position) => ({
            houseId,
            lotId: lot.id,
            assetId: a.id,
            position,
            storageKey: a.displayKey,
            thumbKey: a.thumbKey,
            width: a.width,
            height: a.height,
            altText: position === 0 ? lot.altText.slice(0, 300) : `${lot.altText.slice(0, 280)} (${position + 1})`,
          })),
        });
      }
    });
    // Only a complete set is marked in sync; a lot with a failed image is retried next run.
    if (assets.every(Boolean)) await markImagesSynced(this.prisma, lot.id, images);
  }

  private async ensureAsset(houseId: string, img: NormalizedImage, ref: string, stats: MediaStats, issues: ImportIssue[]): Promise<ReadyAsset | null> {
    // 1) Already stored from this URL?
    const existing = await this.prisma.mediaAsset.findFirst({ where: { houseId, sourceUrl: img.url }, select: READY_SELECT });
    const ready = asReady(existing);
    if (ready) {
      stats.reused++;
      return ready;
    }
    // 2) Download through the SSRF-guarded fetcher and validate the real bytes.
    let original: Buffer;
    try {
      original = await this.fetchImage(img.url);
    } catch (error) {
      return this.fail(existing?.id ?? null, ref, "IMAGE_DOWNLOAD_FAILED", errorText(error), stats, issues);
    }
    const rendered = await renderDerivatives(original, IMPORT_IMAGE_FORMATS);
    if (!rendered.ok) return this.fail(existing?.id ?? null, ref, `IMAGE_${rendered.reason}`, rendered.reason, stats, issues);
    // Identical bytes arriving from two URLs at once are stored once: serialize per content hash.
    return this.withContentLock(`${houseId}:${rendered.sha256}`, () => this.store(houseId, img, ref, existing?.id ?? null, original, rendered, stats, issues));
  }

  private readonly contentLocks = new Map<string, Promise<unknown>>();

  private async withContentLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.contentLocks.get(key) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(fn);
    this.contentLocks.set(key, run);
    try {
      return await run;
    } finally {
      if (this.contentLocks.get(key) === run) this.contentLocks.delete(key);
    }
  }

  private async store(houseId: string, img: NormalizedImage, ref: string, existingId: string | null, original: Buffer, rendered: Extract<Awaited<ReturnType<typeof renderDerivatives>>, { ok: true }>, stats: MediaStats, issues: ImportIssue[]): Promise<ReadyAsset | null> {
    const existing = existingId ? { id: existingId } : null;
    // 3) Same bytes already stored in this house → reuse that asset (no duplicate storage).
    const twin = asReady(await this.prisma.mediaAsset.findFirst({ where: { houseId, sha256: rendered.sha256, status: "READY" }, select: READY_SELECT }));
    if (twin) {
      if (existing) await this.prisma.mediaAsset.delete({ where: { id: existing.id } }).catch(() => undefined);
      stats.reused++;
      return twin;
    }
    // 4) Claim the URL (unique per house) so a parallel lot never stores it twice.
    let assetId: string;
    if (existing) assetId = existing.id;
    else {
      try {
        const row = await this.prisma.mediaAsset.create({
          data: { houseId, status: "PENDING", originalFilename: filenameOf(img.url), contentType: CONTENT_TYPE_BY_FORMAT[rendered.format]!, byteSize: original.length, originalKey: `originals/${houseId}/${randomUUID()}/pending`, sourceUrl: img.url, importBatchId: this.batchId },
          select: { id: true },
        });
        assetId = row.id;
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
        return this.waitForOther(houseId, img.url, stats);
      }
    }
    try {
      const ext = EXTENSION_BY_FORMAT[rendered.format]!;
      const originalKey = `originals/${houseId}/${assetId}/original.${ext}`;
      const displayKey = displayKeyFor(houseId, assetId);
      const thumbKey = thumbKeyFor(houseId, assetId);
      await this.storage.write(originalKey, "private", original, CONTENT_TYPE_BY_FORMAT[rendered.format]!);
      await this.storage.write(displayKey, "public", rendered.display.data, "image/webp");
      await this.storage.write(thumbKey, "public", rendered.thumb, "image/webp");
      await this.prisma.mediaAsset.update({
        where: { id: assetId },
        data: {
          status: "READY",
          contentType: CONTENT_TYPE_BY_FORMAT[rendered.format]!,
          byteSize: original.length,
          sha256: rendered.sha256,
          originalKey,
          displayKey,
          thumbKey,
          width: rendered.display.width,
          height: rendered.display.height,
          rejectReason: null,
          processedAt: new Date(),
          importBatchId: this.batchId,
        },
      });
      stats.imported++;
      stats.bytesStored += original.length + rendered.display.data.length + rendered.thumb.length;
      return { id: assetId, displayKey, thumbKey, width: rendered.display.width, height: rendered.display.height };
    } catch (error) {
      return this.fail(assetId, ref, "IMAGE_STORE_FAILED", errorText(error), stats, issues);
    }
  }

  /** Another worker claimed this URL: wait (bounded) for it to finish. */
  private async waitForOther(houseId: string, url: string, stats: MediaStats): Promise<ReadyAsset | null> {
    for (let i = 0; i < 120; i++) {
      const row = await this.prisma.mediaAsset.findFirst({ where: { houseId, sourceUrl: url }, select: READY_SELECT });
      const ready = asReady(row);
      if (ready) {
        stats.reused++;
        return ready;
      }
      if (!row || row.status === "REJECTED") return null;
      await sleep(500);
    }
    return null;
  }

  /** Records the failure; a previously claimed row (if any) is marked REJECTED for the cleanup job. */
  private async fail(assetId: string | null, ref: string, code: string, message: string, stats: MediaStats, issues: ImportIssue[]): Promise<null> {
    stats.failed++;
    issues.push({ kind: "IMAGE", sourceRef: ref, code, message: message.slice(0, 900) });
    if (assetId) await this.prisma.mediaAsset.update({ where: { id: assetId }, data: { status: "REJECTED", rejectReason: code.slice(0, 300), processedAt: new Date() } }).catch(() => undefined);
    return null;
  }
}

function filenameOf(url: string): string {
  try {
    const last = new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? "image";
    return decodeURIComponent(last).replace(/[^\w.-]+/g, "_").slice(0, 255) || "image";
  } catch {
    return "image";
  }
}

const errorText = (e: unknown) => (e instanceof Error ? `${(e as { code?: string }).code ?? e.name}: ${e.message}` : String(e));
