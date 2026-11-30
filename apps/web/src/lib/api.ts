/**
 * Server-side client for the FIND public API. Used only from Server Components; the
 * internal API URL is a server environment variable and never reaches the browser bundle.
 * The web app has no database access of its own.
 */
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import type {
  AuctionDetailDto,
  AuctionListQuery,
  AuctionSummaryDto,
  CategoryDto,
  HouseDetailDto,
  HouseSummaryDto,
  LotBiddingSnapshotDto,
  LotDetailDto,
  LotSearchQuery,
  LotSort,
  LotSummaryDto,
  PageDto,
  LiveAuctionListItemDto,
  LiveRoomDto,
  PublicHomeContentDto,
  PublicSiteConfigDto,
} from "@find/contracts";

const API_BASE = (process.env.API_INTERNAL_URL ?? "http://localhost:4000").replace(/\/+$/, "");
const TIMEOUT_MS = 8000;

export class ApiRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super(`API request failed (${status} ${code})`);
    this.name = "ApiRequestError";
  }
}

type Query = Record<string, string | number | undefined>;

/** Connection-level failures worth one retry (all API calls here are idempotent GETs). */
const RETRYABLE = new Set(["ECONNREFUSED", "ECONNRESET", "EPIPE", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT"]);

function causeCode(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";
  return (error.cause as { code?: string } | undefined)?.code ?? error.name;
}

async function fetchWithRetry(url: URL, path: string, extraHeaders: Record<string, string> = {}): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetch(url, {
        // Catalogue data is read fresh on every request in package 01 (no stale prices once
        // bidding arrives). A cache/revalidate strategy is planned for the growth package.
        cache: "no-store",
        headers: { accept: "application/json", ...extraHeaders },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      const cause = causeCode(error);
      // Structured server-side log: API path and low-level cause only (no query values or hosts).
      console.error(JSON.stringify({ level: "error", msg: "api_unreachable", path, cause, attempt }));
      if (attempt >= 2 || !RETRYABLE.has(cause)) throw new ApiRequestError(503, "SERVICE_UNAVAILABLE");
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
}

async function request<T>(path: string, query: Query = {}, extraHeaders: Record<string, string> = {}): Promise<T> {
  const url = new URL(`${API_BASE}/api/v1${path}`);
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== "") url.searchParams.set(key, String(value));
  }
  const res = await fetchWithRetry(url, path, extraHeaders);
  if (!res.ok) {
    let code = "INTERNAL_ERROR";
    try {
      const body = (await res.json()) as { error?: { code?: string } };
      code = body.error?.code ?? code;
    } catch {
      /* non-JSON error body */
    }
    throw new ApiRequestError(res.status, code);
  }
  return (await res.json()) as T;
}

/** Like request(), but a 404 renders the Next.js not-found page. */
async function requestOrNotFound<T>(path: string, query?: Query): Promise<T> {
  try {
    return await request<T>(path, query);
  } catch (error) {
    if (error instanceof ApiRequestError && error.status === 404) notFound();
    throw error;
  }
}

const seg = encodeURIComponent;

export const api = {
  categories: () => request<CategoryDto[]>("/categories"),
  houses: (page = 1, pageSize = 60) => request<PageDto<HouseSummaryDto>>("/houses", { page, pageSize }),
  house: (slug: string) => requestOrNotFound<HouseDetailDto>(`/houses/${seg(slug)}`),
  auctions: (q: AuctionListQuery) => request<PageDto<AuctionSummaryDto>>("/auctions", { ...q }),
  auction: (house: string, auction: string) => requestOrNotFound<AuctionDetailDto>(`/houses/${seg(house)}/auctions/${seg(auction)}`),
  auctionLots: (house: string, auction: string, q: { page?: number; pageSize?: number; sort?: LotSort }) =>
    requestOrNotFound<PageDto<LotSummaryDto>>(`/houses/${seg(house)}/auctions/${seg(auction)}/lots`, { ...q }),
  lots: (q: LotSearchQuery) => request<PageDto<LotSummaryDto>>("/lots", { ...q }),
  lot: (house: string, auction: string, lotNumber: string) =>
    requestOrNotFound<LotDetailDto>(`/houses/${seg(house)}/auctions/${seg(auction)}/lots/${seg(lotNumber)}`),
  /** Package 03: authoritative public bidding snapshot of a lot (never confidential values). */
  lotBidding: (house: string, auction: string, lotNumber: string) => request<LotBiddingSnapshotDto>(`/houses/${seg(house)}/auctions/${seg(auction)}/lots/${seg(lotNumber)}/bidding`),
  /** Package 04: running / prepared live auctions and the authoritative live room snapshot. */
  liveAuctions: () => request<LiveAuctionListItemDto[]>("/live-auctions"),
  liveRoom: (house: string, auction: string) => requestOrNotFound<LiveRoomDto>(`/houses/${seg(house)}/auctions/${seg(auction)}/live`),
  /** Phase 04.5: runtime-editable site settings and home page content (public, non-sensitive). */
  siteConfig: () => request<PublicSiteConfigDto>("/site/config"),
  siteHome: (locale: string) => request<PublicHomeContentDto>("/site/home", { locale }),
};

/* ------------------------------------------------------------------ */
/* Authenticated server-side calls (workspace, admin, account)         */
/* ------------------------------------------------------------------ */

/**
 * Forwards the visitor's session cookie and client IP to the API. Used only by Server
 * Components rendering pages for the signed-in user; the API re-checks every permission.
 */
async function forwarded(): Promise<Record<string, string>> {
  const h = await headers();
  const out: Record<string, string> = {};
  const cookie = h.get("cookie");
  if (cookie) out.cookie = cookie;
  const xff = h.get("x-forwarded-for");
  if (xff) out["x-forwarded-for"] = xff;
  return out;
}

export async function authedGet<T>(path: string, query?: Query): Promise<T> {
  return request<T>(path, query, await forwarded());
}

/** 404 and 403 (hidden or not permitted) render the not-found page. */
export async function authedGetOrNotFound<T>(path: string, query?: Query): Promise<T> {
  try {
    return await authedGet<T>(path, query);
  } catch (error) {
    if (error instanceof ApiRequestError && (error.status === 404 || error.status === 403)) notFound();
    throw error;
  }
}

export { seg };
