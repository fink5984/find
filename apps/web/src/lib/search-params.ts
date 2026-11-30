import {
  AUCTION_SORTS,
  AUCTION_WHEN,
  LOT_SORTS,
  PAGINATION,
  SEARCH,
  SLUG_MAX_LENGTH,
  SLUG_PATTERN,
  type AuctionSort,
  type AuctionWhen,
  type LotSort,
} from "@find/contracts";

/**
 * Parses untrusted URL query parameters into values the API will accept. Anything invalid
 * falls back to the default instead of producing an error page, so hand-edited or stale
 * URLs still render something sensible. The API validates again (defence in depth).
 */

export type RawSearchParams = Record<string, string | string[] | undefined>;

function first(sp: RawSearchParams, key: string): string | undefined {
  const v = sp[key];
  return Array.isArray(v) ? v[0] : v;
}

function oneOf<T extends string>(value: string | undefined, allowed: readonly T[], fallback: T): T {
  return allowed.find((a) => a === value) ?? fallback;
}

function slug(value: string | undefined): string | undefined {
  return value && value.length <= SLUG_MAX_LENGTH && SLUG_PATTERN.test(value) ? value : undefined;
}

export function parsePage(value: string | undefined): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= PAGINATION.maxPage ? n : 1;
}

export interface LotSearchState {
  q?: string;
  category?: string;
  house?: string;
  when: AuctionWhen;
  sort: LotSort;
  page: number;
}

export function parseLotSearch(sp: RawSearchParams): LotSearchState {
  const q = first(sp, "q")?.trim().slice(0, SEARCH.maxQueryLength);
  return {
    q: q || undefined,
    category: slug(first(sp, "category")),
    house: slug(first(sp, "house")),
    // Default: lots of upcoming and open auctions (what visitors can still act on).
    when: oneOf(first(sp, "when"), AUCTION_WHEN, "upcoming"),
    sort: oneOf(first(sp, "sort"), LOT_SORTS, "catalog"),
    page: parsePage(first(sp, "page")),
  };
}

export interface AuctionListState {
  house?: string;
  when: Exclude<AuctionWhen, "all">;
  sort: AuctionSort;
  page: number;
}

export function parseAuctionList(sp: RawSearchParams): AuctionListState {
  const when = oneOf(first(sp, "when"), ["upcoming", "past"] as const, "upcoming");
  return {
    house: slug(first(sp, "house")),
    when,
    sort: oneOf(first(sp, "sort"), AUCTION_SORTS, when === "past" ? "starts_latest" : "starts_soon"),
    page: parsePage(first(sp, "page")),
  };
}

export function parseCatalog(sp: RawSearchParams): { sort: LotSort; page: number } {
  return { sort: oneOf(first(sp, "sort"), LOT_SORTS, "catalog"), page: parsePage(first(sp, "page")) };
}
