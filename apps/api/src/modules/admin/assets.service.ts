/**
 * Platform assets (Phase 04.5): images uploaded by platform administrators for platform branding
 * (logo, favicon) and category images. Not tenant-owned; same validation and derivatives as house
 * media (real image bytes, metadata stripped). Originals are private; derivatives are public.
 */
import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { MEDIA_LIMITS, PLATFORM_ASSET_PURPOSES, type PlatformAssetDto, type PlatformAssetPurpose } from "@find/contracts";
import { invalid } from "../../common/errors.js";
import { PrismaService } from "../../database/prisma.service.js";
import { uuidv7 } from "../auction-engine/infrastructure/ids.js";
import { AuditService } from "../audit/audit.service.js";
import { renderDerivatives } from "../media/image-derivatives.js";
import { MediaUrlService } from "../media/media-url.service.js";
import { STORAGE, type StorageDriver } from "../media/storage.js";

@Injectable()
export class PlatformAssetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly urls: MediaUrlService,
    @Inject(STORAGE) private readonly storage: StorageDriver,
  ) {}

  private toDto(r: { id: string; purpose: string; displayKey: string; thumbKey: string; width: number; height: number; originalFilename: string; createdAt: Date }): PlatformAssetDto {
    return { id: r.id, purpose: r.purpose as PlatformAssetPurpose, url: this.urls.url(r.displayKey), thumbnailUrl: this.urls.url(r.thumbKey), width: r.width, height: r.height, originalFilename: r.originalFilename, createdAt: r.createdAt.toISOString() };
  }

  async list(purpose?: PlatformAssetPurpose): Promise<PlatformAssetDto[]> {
    const rows = await this.prisma.client.platformAsset.findMany({ where: purpose ? { purpose } : {}, orderBy: { createdAt: "desc" }, take: 200 });
    return rows.map((r) => this.toDto(r));
  }

  async upload(actorUserId: string, purpose: string, file: { originalname: string; buffer: Buffer; size: number; mimetype?: string } | undefined, requestId: string | null): Promise<PlatformAssetDto> {
    if (!(PLATFORM_ASSET_PURPOSES as readonly string[]).includes(purpose)) throw invalid("purpose", "INVALID_OPTION");
    if (!file?.buffer?.length) throw invalid("file", "REQUIRED");
    if (file.size > MEDIA_LIMITS.maxImageBytes) throw invalid("file", "FILE_TOO_LARGE");
    const rendered = await renderDerivatives(file.buffer);
    if (!rendered.ok) throw invalid("file", rendered.reason);
    const id = uuidv7();
    const name = (file.originalname.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "image").slice(0, 80);
    const originalKey = `platform-originals/${id}/${name}`;
    const displayKey = `u/platform/${id}/display.webp`;
    const thumbKey = `u/platform/${id}/thumb.webp`;
    await this.storage.write(originalKey, "private", file.buffer, file.mimetype ?? "application/octet-stream");
    await this.storage.write(displayKey, "public", rendered.display.data, "image/webp");
    await this.storage.write(thumbKey, "public", rendered.thumb, "image/webp");
    const row = await this.prisma.client.platformAsset.create({
      data: {
        id,
        purpose,
        originalFilename: file.originalname.slice(0, 255),
        contentType: (file.mimetype ?? "application/octet-stream").slice(0, 100),
        byteSize: file.size,
        sha256: createHash("sha256").update(file.buffer).digest("hex"),
        originalKey,
        displayKey,
        thumbKey,
        width: rendered.display.width,
        height: rendered.display.height,
        uploadedById: actorUserId,
      },
    });
    await this.audit.record({ actorUserId, action: "platform.asset_uploaded", targetType: "platform_asset", targetId: id, requestId, metadata: { purpose } });
    return this.toDto(row);
  }
}
