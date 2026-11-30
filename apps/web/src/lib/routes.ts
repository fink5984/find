import type { Locale } from "@/i18n/config";

type QueryValue = string | number | undefined | null;

/** Builds "?a=1&b=2", omitting empty values and default values passed in `defaults`. */
export function qs(params: Record<string, QueryValue>, defaults: Record<string, QueryValue> = {}): string {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    if (defaults[key] !== undefined && String(defaults[key]) === String(value)) continue;
    sp.set(key, String(value));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

const seg = encodeURIComponent;

/** Single place that knows the public URL structure. */
export const routes = {
  home: (l: Locale) => `/${l}`,
  // `when` is never omitted: no value = automatic window (upcoming, else past); see search-params.
  lots: (l: Locale, q: Record<string, QueryValue> = {}) => `/${l}/lots${qs(q, { page: 1, sort: "catalog" })}`,
  auctions: (l: Locale, q: Record<string, QueryValue> = {}) => `/${l}/auctions${qs(q, { page: 1 })}`,
  houses: (l: Locale) => `/${l}/houses`,
  house: (l: Locale, house: string) => `/${l}/houses/${seg(house)}`,
  auction: (l: Locale, house: string, auction: string, q: Record<string, QueryValue> = {}) =>
    `/${l}/houses/${seg(house)}/auctions/${seg(auction)}${qs(q, { page: 1, sort: "catalog" })}`,
  lot: (l: Locale, house: string, auction: string, lotNumber: string) => `/${l}/houses/${seg(house)}/auctions/${seg(auction)}/lots/${seg(lotNumber)}`,
  /** Package 04 live auctions. */
  live: (l: Locale) => `/${l}/live`,
  liveRoom: (l: Locale, house: string, auction: string) => `/${l}/houses/${seg(house)}/auctions/${seg(auction)}/live`,
  hall: (l: Locale) => `/${l}/hall`,
};

/** Personal account (public site, Phase 04.6). */
export const accountRoutes = {
  overview: (l: Locale) => `/${l}/account`,
  profile: (l: Locale) => `/${l}/account/profile`,
  favorites: (l: Locale) => `/${l}/account/favorites`,
  notifications: (l: Locale) => `/${l}/account/notifications`,
  bids: (l: Locale) => `/${l}/account/bids`,
  wins: (l: Locale) => `/${l}/account/wins`,
  registrations: (l: Locale) => `/${l}/account/registrations`,
  following: (l: Locale) => `/${l}/account/following`,
  searches: (l: Locale) => `/${l}/account/searches`,
  settings: (l: Locale) => `/${l}/account/settings`,
};

/**
 * Management system URLs (Phase 04.6). Same-origin paths under `/{locale}/management`; on a
 * dedicated management host the proxy maps these unchanged (see lib/urls.ts).
 */
const M = "management";
export const mgmt = {
  root: (l: Locale) => `/${l}/${M}`,
  platform: (l: Locale, section?: string) => `/${l}/${M}/platform${section ? `/${section}` : ""}`,
};

/** House workspace URLs (inside the management system). */
export const ws = {
  root: (l: Locale) => `/${l}/${M}`,
  house: (l: Locale, h: string) => `/${l}/${M}/houses/${seg(h)}`,
  section: (l: Locale, h: string, section: "auctions" | "catalogs" | "bidders" | "team" | "settings" | "activity" | "live" | "results" | "reports" | "inquiries") => `/${l}/${M}/houses/${seg(h)}/${section}`,
  newAuction: (l: Locale, h: string) => `/${l}/${M}/houses/${seg(h)}/auctions/new`,
  auction: (l: Locale, h: string, a: string, tab?: "catalog" | "import" | "media" | "publish" | "preview" | "live" | "bidding") => `/${l}/${M}/houses/${seg(h)}/auctions/${seg(a)}${tab ? `/${tab}` : ""}`,
  /** Package 04 live studio screens of one auction. */
  live: (l: Locale, h: string, a: string, screen?: "studio" | "auctioneer" | "broadcast" | "room") => `/${l}/${M}/houses/${seg(h)}/auctions/${seg(a)}/live${screen ? `/${screen}` : ""}`,
};

/** Same-origin API paths used from the browser. */
export const apiPath = {
  house: (h: string) => `/api/v1/manage/houses/${seg(h)}`,
  auction: (h: string, a: string) => `/api/v1/manage/houses/${seg(h)}/auctions/${seg(a)}`,
  live: (h: string, a: string) => `/api/v1/manage/houses/${seg(h)}/auctions/${seg(a)}/live`,
  publicLive: (h: string, a: string) => `/api/v1/houses/${seg(h)}/auctions/${seg(a)}/live`,
  publicAuction: (h: string, a: string) => `/api/v1/houses/${seg(h)}/auctions/${seg(a)}`,
};
