import { Controller, HttpCode, Inject, Param, Put, Query, Req } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import type { Request } from "express";
import { forbidden, invalid, notFound } from "../../common/errors.js";
import { MediaService } from "./media.service.js";
import { LocalStorageDriver, STORAGE, type StorageDriver } from "./storage.js";

/**
 * Development storage only: receives the direct upload for a PENDING asset. Authorised by the
 * short-lived HMAC signature in the URL (issued by the upload-slot endpoint), not by cookies.
 * The raw body parser for this route is mounted in app.factory with the size limit.
 */
@ApiExcludeController()
@Controller("media/local-upload")
export class LocalUploadController {
  constructor(
    private readonly media: MediaService,
    @Inject(STORAGE) private readonly storage: StorageDriver,
  ) {}

  @Put(":assetId")
  @HttpCode(204)
  async upload(@Param("assetId") assetId: string, @Query("expires") expires: string, @Query("sig") sig: string, @Req() req: Request): Promise<void> {
    if (!(this.storage instanceof LocalStorageDriver)) throw notFound("Route");
    const target = await this.media.pendingUploadKey(assetId);
    if (!target) throw notFound("Upload");
    if (typeof sig !== "string" || !this.storage.verify(assetId, target.originalKey, Number(expires), sig)) throw forbidden("INVALID_UPLOAD_SIGNATURE");
    const body = req.body as unknown;
    if (!Buffer.isBuffer(body) || body.length === 0) throw invalid("body", "EMPTY_UPLOAD");
    if (body.length > target.byteSize) throw invalid("body", "LARGER_THAN_DECLARED");
    await this.storage.write(target.originalKey, "private", body, target.contentType);
  }
}
