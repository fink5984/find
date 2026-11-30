import { createHmac, timingSafeEqual } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile, copyFile } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutBucketCorsCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { AppConfig, S3Config } from "../../config/app-config.js";

export type Visibility = "private" | "public";

export interface UploadTarget {
  method: "PUT";
  url: string;
  headers: Record<string, string>;
  expiresAt: Date;
}

/**
 * Object storage abstraction. Originals and incoming uploads live in PRIVATE storage; only
 * validated derivatives are written to PUBLIC storage (served by the CDN / local static route).
 * Binary data never goes into PostgreSQL.
 */
export interface StorageDriver {
  readonly kind: "local" | "s3";
  createUploadTarget(assetId: string, key: string, contentType: string, ttlSeconds: number): Promise<UploadTarget>;
  read(key: string, visibility: Visibility): Promise<Buffer>;
  downloadToFile(key: string, visibility: Visibility, filePath: string): Promise<void>;
  write(key: string, visibility: Visibility, body: Buffer, contentType: string): Promise<void>;
  size(key: string, visibility: Visibility): Promise<number | null>;
  remove(key: string, visibility: Visibility): Promise<void>;
}

/** Keys are generated server-side; this guards against traversal regardless. */
export function assertSafeKey(key: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,299}$/.test(key) || key.includes("..") || key.includes("//")) {
    throw new Error(`Unsafe storage key: ${key}`);
  }
}

/* ------------------------------------------------------------------ */
/* Local filesystem (development only)                                 */
/* ------------------------------------------------------------------ */

export class LocalStorageDriver implements StorageDriver {
  readonly kind = "local" as const;
  readonly root: string;
  private readonly signingKey: Buffer;

  constructor(
    localDir: string,
    secret: string,
    private readonly publicWebUrl: string,
  ) {
    this.root = path.resolve(process.cwd(), localDir);
    // Derived, purpose-specific key so the auth secret itself is never used directly here.
    this.signingKey = createHmac("sha256", secret).update("find:local-upload:v1").digest();
  }

  dir(visibility: Visibility): string {
    return path.join(this.root, visibility);
  }

  private file(key: string, visibility: Visibility): string {
    assertSafeKey(key);
    return path.join(this.dir(visibility), ...key.split("/"));
  }

  sign(assetId: string, key: string, expires: number): string {
    return createHmac("sha256", this.signingKey).update(`${assetId}\n${key}\n${expires}`).digest("base64url");
  }

  verify(assetId: string, key: string, expires: number, signature: string): boolean {
    if (!Number.isInteger(expires) || expires < Date.now() / 1000) return false;
    const expected = Buffer.from(this.sign(assetId, key, expires));
    const given = Buffer.from(signature);
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  async createUploadTarget(assetId: string, key: string, contentType: string, ttlSeconds: number): Promise<UploadTarget> {
    const expires = Math.floor(Date.now() / 1000) + ttlSeconds;
    const sig = this.sign(assetId, key, expires);
    return {
      method: "PUT",
      url: `${this.publicWebUrl}/api/v1/media/local-upload/${assetId}?expires=${expires}&sig=${sig}`,
      headers: { "Content-Type": contentType },
      expiresAt: new Date(expires * 1000),
    };
  }

  async writeStream(key: string, visibility: Visibility, stream: Readable): Promise<void> {
    const file = this.file(key, visibility);
    await mkdir(path.dirname(file), { recursive: true });
    await pipeline(stream, createWriteStream(file));
  }

  async read(key: string, visibility: Visibility): Promise<Buffer> {
    return readFile(this.file(key, visibility));
  }

  async downloadToFile(key: string, visibility: Visibility, filePath: string): Promise<void> {
    await copyFile(this.file(key, visibility), filePath);
  }

  async write(key: string, visibility: Visibility, body: Buffer, _contentType?: string): Promise<void> {
    const file = this.file(key, visibility);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, body);
  }

  async size(key: string, visibility: Visibility): Promise<number | null> {
    try {
      return (await stat(this.file(key, visibility))).size;
    } catch {
      return null;
    }
  }

  async remove(key: string, visibility: Visibility): Promise<void> {
    await rm(this.file(key, visibility), { force: true });
  }
}

/* ------------------------------------------------------------------ */
/* S3-compatible (AWS S3, Cloudflare R2, MinIO …)                      */
/* ------------------------------------------------------------------ */

export class S3StorageDriver implements StorageDriver {
  readonly kind = "s3" as const;
  private readonly client: S3Client;

  constructor(private readonly cfg: S3Config) {
    this.client = new S3Client({
      region: cfg.region,
      ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}),
      forcePathStyle: cfg.forcePathStyle,
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
    });
  }

  private bucket(visibility: Visibility): string {
    return visibility === "public" ? this.cfg.publicBucket : this.cfg.privateBucket;
  }

  async createUploadTarget(_assetId: string, key: string, contentType: string, ttlSeconds: number): Promise<UploadTarget> {
    assertSafeKey(key);
    const url = await getSignedUrl(this.client, new PutObjectCommand({ Bucket: this.cfg.privateBucket, Key: key, ContentType: contentType }), { expiresIn: ttlSeconds });
    return { method: "PUT", url, headers: { "Content-Type": contentType }, expiresAt: new Date(Date.now() + ttlSeconds * 1000) };
  }

  async read(key: string, visibility: Visibility): Promise<Buffer> {
    assertSafeKey(key);
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket(visibility), Key: key }));
    return Buffer.from(await res.Body!.transformToByteArray());
  }

  async downloadToFile(key: string, visibility: Visibility, filePath: string): Promise<void> {
    assertSafeKey(key);
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket(visibility), Key: key }));
    await pipeline(res.Body as Readable, createWriteStream(filePath));
  }

  async write(key: string, visibility: Visibility, body: Buffer, contentType: string): Promise<void> {
    assertSafeKey(key);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket(visibility),
        Key: key,
        Body: body,
        ContentType: contentType,
        ...(visibility === "public" ? { CacheControl: "public, max-age=31536000, immutable" } : {}),
      }),
    );
  }

  async size(key: string, visibility: Visibility): Promise<number | null> {
    assertSafeKey(key);
    try {
      const head = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket(visibility), Key: key }));
      return head.ContentLength ?? null;
    } catch {
      return null;
    }
  }

  async remove(key: string, visibility: Visibility): Promise<void> {
    assertSafeKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket(visibility), Key: key }));
  }

  /**
   * Streams a PUBLIC object (used by the /media/u/* route when the bucket itself is not public).
   * Returns null when the object does not exist, `{ notModified: true }` for a matching ETag.
   */
  async openPublic(key: string, ifNoneMatch?: string): Promise<PublicObject | { notModified: true } | null> {
    assertSafeKey(key);
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.cfg.publicBucket, Key: key, ...(ifNoneMatch ? { IfNoneMatch: ifNoneMatch } : {}) }));
      return {
        body: res.Body as Readable,
        contentType: res.ContentType ?? "application/octet-stream",
        contentLength: res.ContentLength ?? null,
        etag: res.ETag ?? null,
        lastModified: res.LastModified ?? null,
      };
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      if (status === 304) return { notModified: true };
      if (status === 404 || (error as { name?: string }).name === "NoSuchKey") return null;
      throw error;
    }
  }

  /** Allows browsers on the given origins to PUT presigned uploads directly into the private bucket. */
  async allowBrowserUploads(origins: string[]): Promise<void> {
    await this.client.send(
      new PutBucketCorsCommand({
        Bucket: this.cfg.privateBucket,
        CORSConfiguration: {
          CORSRules: [{ AllowedOrigins: origins, AllowedMethods: ["PUT"], AllowedHeaders: ["content-type"], ExposeHeaders: ["etag"], MaxAgeSeconds: 3600 }],
        },
      }),
    );
  }
}

export interface PublicObject {
  body: Readable;
  contentType: string;
  contentLength: number | null;
  etag: string | null;
  lastModified: Date | null;
}

export const STORAGE = Symbol("STORAGE");

export function createStorage(config: AppConfig): StorageDriver {
  return config.storage.driver === "s3" ? new S3StorageDriver(config.storage.s3) : new LocalStorageDriver(config.storage.localDir, config.authSecret, config.publicWebUrl);
}
