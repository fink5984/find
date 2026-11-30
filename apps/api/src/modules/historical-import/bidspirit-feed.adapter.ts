/**
 * Source adapter for Bidspirit's public read-only bots feed (https://ai.bidspirit.com/llms.txt):
 * structured JSON published by the platform for crawlers and agents — one document per house
 * listing and one per catalogue (header + every visible lot), with ETag / If-None-Match.
 *
 * Retrieval only. The feed being technically open is NOT a content licence: whether texts and
 * images may be copied into FIND is decided per house by config/historical-import.json.
 */
import { DEFAULT_TUNING, type ImportTuning } from "./config.js";
import { HostPacer, safeGet, SafeHttpError, withRetry } from "./safe-http.js";
import type { CatalogFetch, LangText, SourceAdapter, SourceCatalogRef, SourceHouseListing } from "./types.js";

export const BIDSPIRIT_FEED_HOST = "ai.bidspirit.com";
export const BIDSPIRIT_IMAGE_HOSTS = ["bidspirit-images.global.ssl.fastly.net"] as const;
const BASE = `https://${BIDSPIRIT_FEED_HOST}/services/bots`;
const MAX_DOCUMENT_BYTES = 64 * 1024 * 1024;
const CODE = /^[a-z0-9_-]{1,80}$/;
const KEY = /^[0-9]{1,12}$/;

export type Logger = (level: "info" | "warn" | "error", msg: string, data?: Record<string, unknown>) => void;

export function langText(value: unknown): LangText {
  if (typeof value === "string") return { und: value };
  if (!value || typeof value !== "object") return {};
  const out: LangText = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (typeof v === "string" && /^[a-z]{2}$/.test(k)) out[k] = v;
  return out;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : typeof v === "number" ? String(v) : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export class BidspiritFeedAdapter implements SourceAdapter {
  readonly provider = "bidspirit-feed";
  readonly retrievalMethod = "Bidspirit public read-only bots feed (JSON, one document per catalogue, ETag caching)";
  readonly imageHosts = BIDSPIRIT_IMAGE_HOSTS;
  private readonly pacer: HostPacer;

  constructor(
    private readonly tuning: ImportTuning = DEFAULT_TUNING,
    private readonly log: Logger = () => undefined,
  ) {
    this.pacer = new HostPacer(tuning.minRequestIntervalMs);
  }

  private async get(url: string, etag?: string | null) {
    return withRetry(
      async () => {
        await this.pacer.wait(BIDSPIRIT_FEED_HOST);
        return safeGet(url, {
          allowedHosts: [BIDSPIRIT_FEED_HOST],
          maxBytes: MAX_DOCUMENT_BYTES,
          timeoutMs: this.tuning.requestTimeoutMs,
          headers: { accept: "application/json", ...(etag ? { "if-none-match": etag } : {}) },
        });
      },
      { maxAttempts: this.tuning.maxAttempts, onRetry: (attempt, e, delayMs) => this.log("warn", "source_retry", { url, attempt, code: e.code, delayMs }) },
    );
  }

  private parse(body: Buffer, url: string): unknown {
    try {
      return JSON.parse(body.toString("utf8"));
    } catch {
      throw new SafeHttpError("INVALID_JSON", `Source document is not JSON: ${url}`);
    }
  }

  async listHouse(houseCode: string): Promise<SourceHouseListing> {
    if (!CODE.test(houseCode)) throw new Error(`Invalid house code: ${houseCode}`);
    const url = `${BASE}/houses/${houseCode}`;
    const doc = this.parse((await this.get(url)).body, url) as { house?: Record<string, unknown>; catalogs?: Record<string, unknown>[] };
    if (!doc?.house || !Array.isArray(doc.catalogs)) throw new SafeHttpError("UNEXPECTED_SHAPE", `House document has no house/catalogs: ${houseCode}`);
    if (doc.house.code !== houseCode) throw new SafeHttpError("HOUSE_IDENTITY_MISMATCH", `Feed returned house "${String(doc.house.code)}" for "${houseCode}"`);
    const catalogs: SourceCatalogRef[] = [];
    for (const c of doc.catalogs) {
      const key = str(c.key);
      if (!key || !KEY.test(key)) continue;
      catalogs.push({
        key,
        number: str(c.number),
        date: str(c.date),
        time: str(c.time),
        name: langText(c.name),
        state: str(c.state),
        type: str(c.type) ?? "unknown",
        lotsCount: num(c.lotsCount),
        soldLots: num(c.soldLots),
        currency: str(c.currency),
        url: str(c.url),
      });
    }
    return {
      house: {
        code: houseCode,
        name: langText(doc.house.name),
        address: langText(doc.house.address),
        country: str(doc.house.country),
        region: str(doc.house.region),
        url: str(doc.house.url),
      },
      catalogs,
    };
  }

  async fetchCatalog(houseCode: string, catalogKey: string, etag?: string | null): Promise<CatalogFetch> {
    if (!CODE.test(houseCode) || !KEY.test(catalogKey)) throw new Error(`Invalid catalogue reference: ${houseCode}/${catalogKey}`);
    const url = `${BASE}/catalogs/${houseCode}/${catalogKey}`;
    const res = await this.get(url, etag);
    if (res.status === 304) return { notModified: true };
    const etagHeader = res.headers.etag;
    return { notModified: false, etag: typeof etagHeader === "string" ? etagHeader : null, document: this.parse(res.body, url) };
  }
}
