import { type Prisma } from "@find/db";

/**
 * THE single definition of "publicly visible". Every public query composes these filters;
 * no public endpoint may query houses, auctions or lots without them.
 *
 *  house   → publication_status = PUBLISHED  AND status = ACTIVE (suspended houses disappear)
 *            AND, for an imported historical house (Phase 02.5), rights_status = AUTHORIZED —
 *            externally sourced content is never public without recorded reuse authorization
 *  auction → publication_status = PUBLISHED  AND house is public
 *            (DRAFT, SCHEDULED-not-yet-due, CANCELLED and ARCHIVED never leak)
 *  lot     → publication_status = PUBLISHED  AND auction is public
 *
 * Applies to lists, details, search and every aggregate count.
 */
export const publicHouseWhere = {
  publicationStatus: "PUBLISHED",
  status: "ACTIVE",
  // rights_status is NOT NULL for historical houses (auction_house_historical_source_chk).
  NOT: { isExternalHistorical: true, rightsStatus: { not: "AUTHORIZED" } },
} as const satisfies Prisma.AuctionHouseWhereInput;

export const publicAuctionWhere = {
  publicationStatus: "PUBLISHED",
  // Package 03: simulator/test sandbox auctions are never public (also a DB CHECK).
  isSandbox: false,
  house: publicHouseWhere,
} as const satisfies Prisma.AuctionWhereInput;

export const publicLotWhere = {
  publicationStatus: "PUBLISHED",
  auction: publicAuctionWhere,
} as const satisfies Prisma.LotWhereInput;

/** Upcoming = not yet closed (upcoming, pre-bidding, open or paused); past = closed or cancelled. */
export function auctionWhenFilter(when: "upcoming" | "past" | "all"): Prisma.AuctionWhereInput {
  if (when === "upcoming") return { runState: { in: ["UPCOMING", "PRE_BIDDING", "OPEN", "PAUSED"] } };
  if (when === "past") return { runState: { in: ["CLOSED", "CANCELLED"] } };
  return {};
}

/** Escapes LIKE wildcards so user input is matched literally. */
export function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, (c) => `\\${c}`);
}
