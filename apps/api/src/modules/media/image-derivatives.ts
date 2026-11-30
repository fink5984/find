import { createHash } from "node:crypto";
import sharp, { type Metadata } from "sharp";

/**
 * Validates real image bytes and renders the public derivatives. Shared by direct uploads
 * (MediaService) and the historical importer so both apply exactly the same rules.
 */
/** Formats accepted from staff uploads. */
export const IMAGE_FORMATS: ReadonlySet<string> = new Set(["jpeg", "png", "webp"]);
/**
 * Formats accepted from authorized historical sources: some catalogues publish (animated) GIF
 * photos. The original is preserved as-is; derivatives are a static WebP of the first frame.
 */
export const IMPORT_IMAGE_FORMATS: ReadonlySet<string> = new Set([...IMAGE_FORMATS, "gif"]);
export const DISPLAY_MAX = 1600;
export const THUMB_MAX = 480;
export const MIN_IMAGE_SIDE = 50;
const PIXEL_LIMIT = 120_000_000;

export const CONTENT_TYPE_BY_FORMAT: Record<string, string> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };
export const EXTENSION_BY_FORMAT: Record<string, string> = { jpeg: "jpg", png: "png", webp: "webp", gif: "gif" };

export type DerivativesResult =
  | {
      ok: true;
      /** Detected from the bytes, never from a declared type or URL. */
      format: string;
      sha256: string;
      originalWidth: number;
      originalHeight: number;
      display: { data: Buffer; width: number; height: number };
      thumb: Buffer;
    }
  | { ok: false; reason: "NOT_AN_IMAGE" | "UNSUPPORTED_TYPE" | "IMAGE_TOO_SMALL" | "PROCESSING_FAILED" };

export async function renderDerivatives(original: Buffer, formats: ReadonlySet<string> = IMAGE_FORMATS): Promise<DerivativesResult> {
  let meta: Metadata;
  try {
    meta = await sharp(original, { limitInputPixels: PIXEL_LIMIT, failOn: "error" }).metadata();
  } catch {
    return { ok: false, reason: "NOT_AN_IMAGE" };
  }
  if (!meta.format || !formats.has(meta.format)) return { ok: false, reason: "UNSUPPORTED_TYPE" };
  if (!meta.width || !meta.height || meta.width < MIN_IMAGE_SIDE || meta.height < MIN_IMAGE_SIDE) return { ok: false, reason: "IMAGE_TOO_SMALL" };
  try {
    // .rotate() applies EXIF orientation; output strips metadata (incl. GPS) by default.
    const display = await sharp(original, { limitInputPixels: PIXEL_LIMIT }).rotate().resize({ width: DISPLAY_MAX, height: DISPLAY_MAX, fit: "inside", withoutEnlargement: true }).webp({ quality: 82 }).toBuffer({ resolveWithObject: true });
    const thumb = await sharp(original, { limitInputPixels: PIXEL_LIMIT }).rotate().resize({ width: THUMB_MAX, height: THUMB_MAX, fit: "inside", withoutEnlargement: true }).webp({ quality: 74 }).toBuffer();
    return {
      ok: true,
      format: meta.format,
      sha256: createHash("sha256").update(original).digest("hex"),
      originalWidth: meta.width,
      originalHeight: meta.height,
      display: { data: display.data, width: display.info.width, height: display.info.height },
      thumb,
    };
  } catch {
    return { ok: false, reason: "PROCESSING_FAILED" };
  }
}

export const displayKeyFor = (houseId: string, assetId: string) => `u/${houseId}/${assetId}/display.webp`;
export const thumbKeyFor = (houseId: string, assetId: string) => `u/${houseId}/${assetId}/thumb.webp`;
