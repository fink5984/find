/**
 * Query-parameter contract for list endpoints. The API enforces these bounds
 * and whitelists; the web app uses the same constants to build URLs.
 */

export const PAGINATION = {
  defaultPage: 1,
  /** Hard ceiling to prevent deep OFFSET scans. */
  maxPage: 500,
  defaultPageSize: 24,
  minPageSize: 1,
  maxPageSize: 60,
} as const;

export const SEARCH = {
  maxQueryLength: 100,
} as const;

/** `catalog` = auction date, then catalogue order (within one auction: catalogue order). */
export const LOT_SORTS = ["catalog", "price_asc", "price_desc", "newest"] as const;
export type LotSort = (typeof LOT_SORTS)[number];

export const AUCTION_SORTS = ["starts_soon", "starts_latest", "title"] as const;
export type AuctionSort = (typeof AUCTION_SORTS)[number];

export const HOUSE_SORTS = ["name"] as const;
export type HouseSort = (typeof HOUSE_SORTS)[number];

/** Time-window filter (by auction lifecycle): upcoming = not yet closed, past = closed. */
export const AUCTION_WHEN = ["upcoming", "past", "all"] as const;
export type AuctionWhen = (typeof AUCTION_WHEN)[number];

export interface PageQuery {
  page?: number;
  pageSize?: number;
}

export interface LotSearchQuery extends PageQuery {
  q?: string;
  when?: AuctionWhen;
  category?: string;
  house?: string;
  sort?: LotSort;
}

export interface AuctionListQuery extends PageQuery {
  house?: string;
  when?: AuctionWhen;
  sort?: AuctionSort;
}

/** Slug format used for houses, auctions and categories. */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SLUG_MAX_LENGTH = 80;

/**
 * Lot numbers: 1–6 digits followed by an optional 1–2 letter suffix (e.g. "24", "24A", "1003BB").
 * Stored upper-case; lookups normalise input first.
 */
export const LOT_NUMBER_PATTERN = /^[0-9]{1,6}[A-Z]{0,2}$/;

export function normalizeLotNumber(input: string): string | null {
  const value = input.trim().toUpperCase();
  return LOT_NUMBER_PATTERN.test(value) ? value : null;
}
