import { Inject, Injectable } from "@nestjs/common";
import type { ImageDto } from "@find/contracts";
import { APP_CONFIG, type AppConfig } from "../../config/app-config.js";

export interface StoredImage {
  storageKey: string;
  thumbKey?: string | null;
  width: number;
  height: number;
  altText: string | null;
}

/**
 * Media module (package 01 scope): resolves stored object keys to public URLs.
 * Uploads, signed URLs, staging/approval buckets and CDN arrive with the media package.
 */
@Injectable()
export class MediaUrlService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  url(storageKey: string): string {
    const key = storageKey
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/");
    return `${this.config.mediaBaseUrl}/${key}`;
  }

  toDto(image: StoredImage, fallbackAlt: string): ImageDto {
    return {
      url: this.url(image.storageKey),
      thumbnailUrl: image.thumbKey ? this.url(image.thumbKey) : null,
      width: image.width,
      height: image.height,
      alt: image.altText ?? fallbackAlt,
    };
  }
}
