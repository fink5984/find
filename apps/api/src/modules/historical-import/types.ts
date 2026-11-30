/**
 * Historical import (Phase 02.5) — provider-neutral types.
 *
 * Pipeline: SourceAdapter (retrieval) → validate (raw shape) → normalize (pure mapping) →
 * persist (DB, per-auction batches) → media (download, validate, store) → verify / report.
 * A new provider only has to implement SourceAdapter and its validate/normalize step.
 */
import type { LotStatus } from "@find/contracts";

/** Text per language as the source published it: { he: "…", en: "…" }. */
export type LangText = Partial<Record<string, string>>;

export type ExternalResult = "SOLD" | "UNSOLD" | "WITHDRAWN" | "CANCELLED" | "RESULT_UNKNOWN";
export type RightsStatus = "UNVERIFIED" | "AUTHORIZED" | "RESTRICTED" | "REVOKED";

export interface SourceHouseInfo {
  code: string;
  name: LangText;
  address: LangText;
  country: string | null;
  region: string | null;
  url: string | null;
}

/** One catalogue entry from a house listing (cheap; no lots). */
export interface SourceCatalogRef {
  key: string;
  number: string | null;
  date: string | null;
  time: string | null;
  name: LangText;
  state: string | null;
  type: string;
  lotsCount: number | null;
  soldLots: number | null;
  currency: string | null;
  url: string | null;
}

export interface SourceHouseListing {
  house: SourceHouseInfo;
  catalogs: SourceCatalogRef[];
}

export type CatalogFetch = { notModified: true } | { notModified: false; etag: string | null; document: unknown };

/** Retrieval only. Implementations must respect provider limits and never bypass access controls. */
export interface SourceAdapter {
  readonly provider: string;
  /** Human description of how data is retrieved (documented in reports). */
  readonly retrievalMethod: string;
  /** Hosts images may be downloaded from (SSRF allow-list). */
  readonly imageHosts: readonly string[];
  listHouse(houseCode: string): Promise<SourceHouseListing>;
  fetchCatalog(houseCode: string, catalogKey: string, etag?: string | null): Promise<CatalogFetch>;
}

/* ---------------------------- normalized ---------------------------- */

export interface NormalizedHouse {
  sourceHouseId: string;
  slug: string;
  name: string;
  countryCode: string | null;
  timezone: string;
  websiteUrl: string | null;
  defaultCurrency: string;
  sourceUrl: string | null;
  sourceContent: Record<string, unknown>;
  hash: string;
}

export interface NormalizedAuction {
  sourceAuctionId: string;
  slug: string;
  /** Null when the source number does not fit the FIND format (raw kept in sourceContent). */
  auctionNumber: string | null;
  title: string;
  description: string | null;
  format: "LIVE" | "TIMED";
  startsAt: Date;
  endsAt: Date | null;
  timezone: string;
  currency: string;
  location: string | null;
  buyerPremiumBps: number;
  collectionInfo: string | null;
  /** Lots expected by the source header (may differ from lots in the document). */
  declaredLotCount: number | null;
  sourceUrl: string | null;
  sourceState: string;
  sourceContent: Record<string, unknown>;
  hash: string;
}

export interface NormalizedImage {
  url: string;
  position: number;
}

export interface NormalizedLot {
  sourceLotId: string;
  lotNumber: string;
  sortOrder: number;
  title: string;
  subtitle: string | null;
  description: string | null;
  conditionReport: string | null;
  tags: string[];
  /** Source category texts, mapped to a FIND category by the CategoryMapper. */
  sourceCategory: LangText | null;
  startingPriceMinor: bigint;
  estimateLowMinor: bigint | null;
  estimateHighMinor: bigint | null;
  result: {
    status: ExternalResult;
    lotStatus: LotStatus;
    soldPriceMinor: bigint | null;
    soldPriceBasis: "HAMMER" | "HAMMER_PLUS_PREMIUM" | "UNSPECIFIED" | null;
    soldAt: Date | null;
    bidCount: number | null;
  };
  images: NormalizedImage[];
  sourceUrl: string | null;
  sourceContent: Record<string, unknown>;
  hash: string;
}

export interface ImportIssue {
  kind: "HOUSE" | "AUCTION" | "LOT" | "IMAGE";
  sourceRef: string;
  code: string;
  message: string;
}

export interface NormalizedCatalog {
  auction: NormalizedAuction;
  lots: NormalizedLot[];
  issues: ImportIssue[];
  /** Number of lots in the source document (before skipping invalid ones). */
  sourceLotCount: number;
  languages: string[];
}
