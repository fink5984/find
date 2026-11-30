/**
 * Phase 04.6 — buyer account contracts (public site): favourites, followed houses, saved
 * searches, notifications and preferences, my bids, my wins, lot inquiries, auction reminders,
 * plus the management-entry task counts.
 *
 * These are PRIVATE to the signed-in user. They never contain another bidder's identity, private
 * maximum or a reserve price.
 */
import type { AuctionRefDto, HouseRefDto, LotSummaryDto, MoneyDto } from "./index.js";

/* ------------------------------------------------------------------ */
/* Lot reference (public identity of a lot)                            */
/* ------------------------------------------------------------------ */

export interface LotRefInput {
  houseSlug: string;
  auctionSlug: string;
  lotNumber: string;
}

/** "house/auction/lotNumber" — the key used by the web app to mark favourite lots. */
export function lotKey(r: LotRefInput): string {
  return `${r.houseSlug}/${r.auctionSlug}/${r.lotNumber}`;
}

/* ------------------------------------------------------------------ */
/* Favourites                                                          */
/* ------------------------------------------------------------------ */

export interface FavoriteDto {
  key: string;
  addedAt: string;
  lot: LotSummaryDto;
}

export const FAVORITE_WHEN = ["all", "upcoming", "live", "past"] as const;
export type FavoriteWhen = (typeof FAVORITE_WHEN)[number];

/** Result of merging guest (device-local) favourites into the account on sign-in. */
export interface FavoriteMergeResultDto {
  added: number;
  alreadyPresent: number;
  /** References that no longer resolve to a public lot (dropped, never an error). */
  unavailable: number;
  keys: string[];
}

/* ------------------------------------------------------------------ */
/* Followed houses                                                     */
/* ------------------------------------------------------------------ */

export interface FollowedHouseDto {
  house: HouseRefDto;
  notifyNewAuctions: boolean;
  followedAt: string;
  upcomingAuctions: number;
}

/* ------------------------------------------------------------------ */
/* Saved searches                                                      */
/* ------------------------------------------------------------------ */

/** Structured criteria (never code or SQL). Mirrors the public lot search parameters. */
export interface SavedSearchCriteria {
  q?: string;
  category?: string;
  house?: string;
  when?: "upcoming" | "live" | "past";
  minPrice?: string;
  maxPrice?: string;
  currency?: string;
}

export interface SavedSearchDto {
  id: string;
  name: string;
  criteria: SavedSearchCriteria;
  alertsEnabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastCheckedAt: string | null;
}

export const SAVED_SEARCH_LIMIT = 50;

/* ------------------------------------------------------------------ */
/* Notifications                                                       */
/* ------------------------------------------------------------------ */

export const NOTIFICATION_TYPES = [
  "BID_ACCEPTED",
  "OUTBID",
  "LEADING_AGAIN",
  "LOT_WON",
  "FAVORITE_LOT_SOON",
  "AUCTION_STARTING_SOON",
  "AUCTION_STARTED",
  "AUCTION_POSTPONED",
  "AUCTION_CANCELLED",
  "FOLLOWED_HOUSE_NEW_AUCTION",
  "SAVED_SEARCH_MATCH",
  "REGISTRATION_APPROVED",
  "REGISTRATION_DECLINED",
  "REGISTRATION_UPDATED",
  "INQUIRY_ANSWERED",
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** Groups shown as filters in the notification centre. */
export const NOTIFICATION_GROUPS: Record<"bidding" | "auctions" | "following" | "account", readonly NotificationType[]> = {
  bidding: ["BID_ACCEPTED", "OUTBID", "LEADING_AGAIN", "LOT_WON"],
  auctions: ["FAVORITE_LOT_SOON", "AUCTION_STARTING_SOON", "AUCTION_STARTED", "AUCTION_POSTPONED", "AUCTION_CANCELLED"],
  following: ["FOLLOWED_HOUSE_NEW_AUCTION", "SAVED_SEARCH_MATCH"],
  account: ["REGISTRATION_APPROVED", "REGISTRATION_DECLINED", "REGISTRATION_UPDATED", "INQUIRY_ANSWERED"],
};

export interface NotificationTargetDto {
  houseSlug: string | null;
  auctionSlug: string | null;
  lotNumber: string | null;
  /** False when the referenced auction / lot is no longer publicly available. */
  available: boolean;
}

export interface NotificationDto {
  id: string;
  type: NotificationType;
  createdAt: string;
  readAt: string | null;
  /** Display data captured when the notification was created (titles, amounts). */
  data: {
    houseName?: string;
    auctionTitle?: string;
    lotTitle?: string;
    lotNumber?: string;
    amount?: MoneyDto;
    searchName?: string;
    matchCount?: number;
    startsAt?: string;
    message?: string;
  };
  target: NotificationTargetDto;
}

export interface NotificationCountDto {
  unread: number;
}

export type NotificationChannel = "inApp" | "email";

/** Per-type channel choices; operational notifications are separate from marketing consent. */
export interface NotificationPreferencesDto {
  types: Record<NotificationType, { inApp: boolean; email: boolean }>;
  /** Notification sounds inside the live auction room. */
  liveSounds: boolean;
  /** Marketing / newsletter consent — independent of operational notifications. Off by default. */
  marketing: boolean;
  updatedAt: string | null;
}

/** Defaults: everything in-app; email only for the important operational events. */
export const NOTIFICATION_EMAIL_DEFAULTS: Readonly<Record<NotificationType, boolean>> = {
  BID_ACCEPTED: false,
  OUTBID: true,
  LEADING_AGAIN: false,
  LOT_WON: true,
  FAVORITE_LOT_SOON: false,
  AUCTION_STARTING_SOON: true,
  AUCTION_STARTED: false,
  AUCTION_POSTPONED: true,
  AUCTION_CANCELLED: true,
  FOLLOWED_HOUSE_NEW_AUCTION: true,
  SAVED_SEARCH_MATCH: true,
  REGISTRATION_APPROVED: false,
  REGISTRATION_DECLINED: false,
  REGISTRATION_UPDATED: false,
  INQUIRY_ANSWERED: true,
};

/* ------------------------------------------------------------------ */
/* My bids / my wins                                                   */
/* ------------------------------------------------------------------ */

export type MyBidStatus = "LEADING" | "OUTBID" | "WON" | "LOST" | "NOT_SOLD" | "CLOSED";

export interface MyBidDto {
  lot: LotSummaryDto;
  myBidCount: number;
  myHighestBid: MoneyDto | null;
  /** The user's own active maximum (proxy) instruction, if any — visible to the owner only. */
  myMaximum: MoneyDto | null;
  currentPrice: MoneyDto | null;
  status: MyBidStatus;
  lastBidAt: string | null;
}

export interface MyWinDto {
  lot: LotSummaryDto;
  hammer: MoneyDto;
  /** Buyer's premium on the hammer when the auction defines one (basis points), else null. */
  buyerPremium: MoneyDto | null;
  buyerPremiumBps: number | null;
  /** Engine award status; settlement itself arrives in Phase 06. */
  status: "AWAITING_SETTLEMENT" | "VOIDED";
  closedAt: string;
  contactInfo: string | null;
  collectionInfo: string | null;
}

/* ------------------------------------------------------------------ */
/* Reminders and inquiries                                             */
/* ------------------------------------------------------------------ */

export interface ReminderStateDto {
  reminded: boolean;
}

export interface LotInquiryInput {
  message: string;
}

export interface LotInquiryCreatedDto {
  id: string;
  createdAt: string;
}

export const INQUIRY_STATUSES = ["NEW", "ANSWERED", "CLOSED"] as const;
export type InquiryStatus = (typeof INQUIRY_STATUSES)[number];

/** Staff view of a buyer question (house workspace). The asker's email is shown to the house only. */
export interface ManageInquiryDto {
  id: string;
  status: InquiryStatus;
  message: string;
  reply: string | null;
  createdAt: string;
  answeredAt: string | null;
  asker: { name: string; email: string };
  lot: { lotNumber: string; title: string; auctionSlug: string; auctionTitle: string };
}

/* ------------------------------------------------------------------ */
/* Management entry tasks                                              */
/* ------------------------------------------------------------------ */

export interface ManagementTasksDto {
  houses: { houseSlug: string; pendingRegistrations: number; openInquiries: number; draftAuctions: number; liveSessions: number }[];
  /** Present for platform administrators only. */
  platform: { suspendedHouses: number; failedOutbox: number; failedEmails: number } | null;
}

/** Engine-backed account overview counters. */
export interface AccountOverviewDto {
  favorites: number;
  unreadNotifications: number;
  activeBids: number;
  wins: number;
  registrations: number;
  following: number;
  savedSearches: number;
}

export type { AuctionRefDto };
