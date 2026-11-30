import {
  AUCTION_SORTS,
  AUCTION_WHEN,
  LOT_RESULT_FILTERS,
  LOT_SORTS,
  PAGINATION,
  SEARCH,
  SLUG_MAX_LENGTH,
  SLUG_PATTERN,
  type AuctionSort,
  type AuctionWhen,
  type LotResultFilter,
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
  /**
   * False when the URL names no (valid) time window: the page then shows upcoming lots, or
   * falls back to past ones when nothing is upcoming (e.g. a catalogue of historical sales).
   */
  whenExplicit: boolean;
  sort: LotSort;
  page: number;
}

export function parseLotSearch(sp: RawSearchParams): LotSearchState {
  const q = first(sp, "q")?.trim().slice(0, SEARCH.maxQueryLength);
  const rawWhen = first(sp, "when");
  return {
    q: q || undefined,
    category: slug(first(sp, "category")),
    house: slug(first(sp, "house")),
    // Default: lots of upcoming and open auctions (what visitors can still act on).
    when: oneOf(rawWhen, AUCTION_WHEN, "upcoming"),
    whenExplicit: (AUCTION_WHEN as readonly string[]).includes(rawWhen ?? ""),
    sort: oneOf(first(sp, "sort"), LOT_SORTS, "catalog"),
    page: parsePage(first(sp, "page")),
  };
}

export interface AuctionListState {
  house?: string;
  when: Exclude<AuctionWhen, "all">;
  /** See LotSearchState.whenExplicit. */
  whenExplicit: boolean;
  sort: AuctionSort;
  /** False when the sort is the time window's default (it then follows a fallback window). */
  sortExplicit: boolean;
  page: number;
}

export const defaultAuctionSort = (when: Exclude<AuctionWhen, "all">): AuctionSort => (when === "past" ? "starts_latest" : "starts_soon");

export function parseAuctionList(sp: RawSearchParams): AuctionListState {
  const rawWhen = first(sp, "when");
  const when = oneOf(rawWhen, ["upcoming", "past"] as const, "upcoming");
  const rawSort = first(sp, "sort");
  const sortExplicit = (AUCTION_SORTS as readonly string[]).includes(rawSort ?? "");
  return {
    house: slug(first(sp, "house")),
    when,
    whenExplicit: rawWhen === "upcoming" || rawWhen === "past",
    sort: oneOf(rawSort, AUCTION_SORTS, defaultAuctionSort(when)),
    sortExplicit,
    page: parsePage(first(sp, "page")),
  };
}

/** Phase 04.6 auction catalogue state: search within the sale, category, result, price range. */
export interface CatalogState {
  sort: LotSort;
  page: number;
  q?: string;
  category?: string;
  result?: LotResultFilter;
  minPrice?: string;
  maxPrice?: string;
}

const AMOUNT = /^[0-9][0-9,]{0,17}(\.[0-9]{1,4})?$/;

export function parseCatalog(sp: RawSearchParams): CatalogState {
  const q = first(sp, "q")?.trim().slice(0, SEARCH.maxQueryLength);
  const result = first(sp, "result");
  const min = first(sp, "minPrice")?.trim();
  const max = first(sp, "maxPrice")?.trim();
  return {
    sort: oneOf(first(sp, "sort"), LOT_SORTS, "catalog"),
    page: parsePage(first(sp, "page")),
    q: q || undefined,
    category: slug(first(sp, "category")),
    result: (LOT_RESULT_FILTERS as readonly string[]).includes(result ?? "") ? (result as LotResultFilter) : undefined,
    minPrice: min && AMOUNT.test(min) ? min : undefined,
    maxPrice: max && AMOUNT.test(max) ? max : undefined,
  };
}

/** Query object of a catalogue state (for links that keep the current filters). */
export function catalogQuery(s: CatalogState, overrides: Partial<CatalogState> = {}): Record<string, string | number | undefined> {
  const m = { ...s, ...overrides };
  return { q: m.q, category: m.category, result: m.result, minPrice: m.minPrice, maxPrice: m.maxPrice, sort: m.sort, page: m.page };
}
