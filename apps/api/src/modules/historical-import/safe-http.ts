/**
 * Outbound HTTP for importers, hardened against SSRF and hostile responses:
 *  - https only, host must be on the caller's allow-list (exact match);
 *  - the resolved IP is validated AT CONNECT TIME (custom `lookup`), so DNS rebinding cannot
 *    switch a vetted host name to an internal address; any private/reserved address is refused;
 *  - redirects are followed manually (max 3) and every hop is re-validated;
 *  - body size is capped on the DECOMPRESSED stream; requests time out;
 *  - retries with exponential backoff + jitter for network errors, 429 and 5xx, honouring
 *    Retry-After; a per-host minimum interval keeps request rates polite.
 */
import dns from "node:dns";
import https from "node:https";
import net from "node:net";
import { createGunzip, createBrotliDecompress, createInflate } from "node:zlib";
import type { Readable } from "node:stream";

export class SafeHttpError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly options: { status?: number; retryable?: boolean; retryAfterMs?: number } = {},
  ) {
    super(message);
    this.name = "SafeHttpError";
  }
  get retryable(): boolean {
    return this.options.retryable ?? false;
  }
}

export interface SafeGetOptions {
  allowedHosts: readonly string[];
  maxBytes: number;
  timeoutMs: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
}

export interface SafeResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  finalUrl: string;
}

/* ------------------------- address validation ------------------------- */

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

const V4_BLOCKED: [string, number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
];

function isPublicV4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  return !V4_BLOCKED.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) === (ipv4ToInt(base) & mask);
  });
}

/** Expands an IPv6 address to 8 hextets (handles "::" and an embedded IPv4 tail). */
function expandV6(ip: string): number[] | null {
  let addr = ip.toLowerCase().split("%")[0]!;
  const v4 = addr.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    if (net.isIPv4(v4[1]!) === false) return null;
    const n = ipv4ToInt(v4[1]!);
    addr = addr.slice(0, -v4[1]!.length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, tail] = addr.split("::") as [string, string | undefined];
  const h = head ? head.split(":") : [];
  const t = tail !== undefined && tail !== "" ? tail.split(":") : [];
  const fill = addr.includes("::") ? 8 - h.length - t.length : 0;
  const parts = [...h, ...Array(Math.max(fill, 0)).fill("0"), ...t];
  if (parts.length !== 8) return null;
  return parts.map((p) => parseInt(p, 16));
}

function isPublicV6(ip: string): boolean {
  const p = expandV6(ip);
  if (!p) return false;
  const [a, b] = [p[0]!, p[1]!];
  if (p.every((x) => x === 0)) return false; // ::
  if (p.slice(0, 7).every((x) => x === 0) && p[7] === 1) return false; // ::1
  // IPv4-mapped (::ffff:a.b.c.d) / NAT64 (64:ff9b::/96): judge the embedded IPv4.
  const embedded = () => `${p[6]! >> 8}.${p[6]! & 255}.${p[7]! >> 8}.${p[7]! & 255}`;
  if (p.slice(0, 5).every((x) => x === 0) && p[5] === 0xffff) return isPublicV4(embedded());
  if (a === 0x64 && b === 0xff9b) return isPublicV4(embedded());
  if ((a & 0xfe00) === 0xfc00) return false; // fc00::/7 unique local
  if ((a & 0xffc0) === 0xfe80) return false; // fe80::/10 link local
  if ((a & 0xff00) === 0xff00) return false; // multicast
  if (a === 0x2001 && b === 0x0db8) return false; // documentation
  if (p.slice(0, 6).every((x) => x === 0)) return false; // deprecated IPv4-compatible ::a.b.c.d
  return true;
}

/** True only for globally routable unicast addresses. */
export function isPublicAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return isPublicV4(ip);
  if (net.isIPv6(ip)) return isPublicV6(ip);
  return false;
}

/** Validates scheme + host against the allow-list. Returns the parsed URL. */
export function assertAllowedUrl(raw: string, allowedHosts: readonly string[]): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SafeHttpError("URL_INVALID", "Invalid URL");
  }
  if (url.protocol !== "https:") throw new SafeHttpError("URL_SCHEME_BLOCKED", `Only https is allowed (${url.protocol})`);
  if (url.username || url.password) throw new SafeHttpError("URL_CREDENTIALS_BLOCKED", "URLs with credentials are not allowed");
  if (url.port && url.port !== "443") throw new SafeHttpError("URL_PORT_BLOCKED", "Only the default https port is allowed");
  const host = url.hostname.toLowerCase();
  if (net.isIP(host.replace(/^\[|\]$/g, ""))) throw new SafeHttpError("URL_IP_LITERAL_BLOCKED", "IP-literal hosts are not allowed");
  if (!allowedHosts.includes(host)) throw new SafeHttpError("URL_HOST_NOT_ALLOWED", `Host ${host} is not an approved source`);
  return url;
}

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void;

/** dns.lookup replacement that refuses any non-public resolution (runs at connect time). */
export function guardedLookup(hostname: string, options: dns.LookupOptions, callback: LookupCb): void {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "");
    const list = addresses as dns.LookupAddress[];
    const bad = list.find((a) => !isPublicAddress(a.address));
    if (!list.length || bad) {
      const e = new Error(`Resolved address for ${hostname} is not public`) as NodeJS.ErrnoException;
      e.code = "EADDR_BLOCKED";
      return callback(e, "");
    }
    if (options.all) return callback(null, list);
    return callback(null, list[0]!.address, list[0]!.family);
  });
}

/* ------------------------------ request ------------------------------- */

function decode(res: Readable, encoding: string | undefined): Readable {
  if (encoding === "gzip" || encoding === "x-gzip") return res.pipe(createGunzip());
  if (encoding === "br") return res.pipe(createBrotliDecompress());
  if (encoding === "deflate") return res.pipe(createInflate());
  return res;
}

function once(url: URL, opts: SafeGetOptions): Promise<SafeResponse & { location?: string }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: "GET",
        lookup: guardedLookup as never,
        headers: { "accept-encoding": "gzip, br", "user-agent": "FIND-historical-importer/1.0", ...opts.headers },
        timeout: opts.timeoutMs,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          resolve({ status, headers: res.headers, body: Buffer.alloc(0), finalUrl: url.href, location: res.headers.location });
          return;
        }
        const declared = Number(res.headers["content-length"] ?? "0");
        if (declared > opts.maxBytes && !res.headers["content-encoding"]) {
          res.destroy();
          reject(new SafeHttpError("RESPONSE_TOO_LARGE", `Response exceeds ${opts.maxBytes} bytes`));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        const stream = decode(res, res.headers["content-encoding"] as string | undefined);
        stream.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > opts.maxBytes) {
            stream.destroy();
            res.destroy();
            reject(new SafeHttpError("RESPONSE_TOO_LARGE", `Response exceeds ${opts.maxBytes} bytes`));
            return;
          }
          chunks.push(chunk);
        });
        stream.on("end", () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks), finalUrl: url.href }));
        stream.on("error", (e) => reject(new SafeHttpError("RESPONSE_DECODE_FAILED", e.message, { retryable: true })));
      },
    );
    req.on("timeout", () => req.destroy(new SafeHttpError("TIMEOUT", "Request timed out", { retryable: true })));
    req.on("error", (e) => {
      if (e instanceof SafeHttpError) return reject(e);
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "EADDR_BLOCKED") return reject(new SafeHttpError("ADDRESS_BLOCKED", e.message));
      reject(new SafeHttpError("NETWORK_ERROR", `${code ?? "error"}: ${e.message}`, { retryable: true }));
    });
    req.end();
  });
}

/** One GET with manual, re-validated redirects. Non-2xx/304 statuses are raised as errors. */
export async function safeGet(rawUrl: string, opts: SafeGetOptions): Promise<SafeResponse> {
  let url = assertAllowedUrl(rawUrl, opts.allowedHosts);
  for (let hop = 0; hop <= (opts.maxRedirects ?? 3); hop++) {
    const res = await once(url, opts);
    if (res.location) {
      url = assertAllowedUrl(new URL(res.location, url).href, opts.allowedHosts);
      continue;
    }
    if (res.status === 304 || (res.status >= 200 && res.status < 300)) return res;
    const retryAfter = Number(res.headers["retry-after"]);
    const retryable = res.status === 429 || res.status >= 500;
    throw new SafeHttpError(`HTTP_${res.status}`, `Source answered HTTP ${res.status}`, { status: res.status, retryable, retryAfterMs: Number.isFinite(retryAfter) ? retryAfter * 1000 : undefined });
  }
  throw new SafeHttpError("TOO_MANY_REDIRECTS", "Too many redirects");
}

/* ------------------------- retries & pacing --------------------------- */

export interface RetryOptions {
  maxAttempts: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  onRetry?: (attempt: number, error: SafeHttpError, delayMs: number) => void;
  sleep?: (ms: number) => Promise<void>;
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function withRetry<T>(fn: () => Promise<T>, o: RetryOptions): Promise<T> {
  const base = o.baseDelayMs ?? 500;
  const max = o.maxDelayMs ?? 30_000;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (!(error instanceof SafeHttpError) || !error.retryable || attempt >= o.maxAttempts) throw error;
      const backoff = Math.min(max, base * 2 ** (attempt - 1));
      const delay = Math.max(error.options.retryAfterMs ?? 0, Math.round(backoff / 2 + Math.random() * (backoff / 2)));
      o.onRetry?.(attempt, error, delay);
      await (o.sleep ?? sleep)(delay);
    }
  }
}

/** Serializes request starts per host with a minimum spacing. */
export class HostPacer {
  private readonly next = new Map<string, number>();
  constructor(private readonly minIntervalMs: number) {}
  async wait(host: string): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, this.next.get(host) ?? 0);
    this.next.set(host, at + this.minIntervalMs);
    if (at > now) await sleep(at - now);
  }
}
