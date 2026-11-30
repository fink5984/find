import { readFileSync } from "node:fs";
import path from "node:path";
import type { RightsStatus } from "./types.js";

/**
 * Import targets + content-rights configuration (config/historical-import.json, reviewed in git).
 * Rights are a business fact recorded by people, never inferred by code: content is persisted
 * only for AUTHORIZED houses with a reference to where the permission is documented.
 */
export interface HouseRights {
  status: RightsStatus;
  reference: string | null;
  allowText: boolean;
  allowImages: boolean;
  allowPublish: boolean;
}

export interface TargetHouse {
  code: string;
  slug: string;
  displayName: { he?: string; en?: string };
  timezone: string;
  websiteUrl: string | null;
  discoveryUrls: string[];
  rights: HouseRights;
}

export interface ImportTargets {
  provider: string;
  houses: TargetHouse[];
}

export interface ImportTuning {
  /** Catalogues fetched / imported in parallel. */
  catalogConcurrency: number;
  /** Image downloads in parallel (per process). */
  imageConcurrency: number;
  /** Lots written per database transaction. */
  lotBatchSize: number;
  /** Minimum delay between requests to one source host (ms). */
  minRequestIntervalMs: number;
  maxAttempts: number;
  /** Largest image accepted from a source (bytes). */
  maxImageBytes: number;
  requestTimeoutMs: number;
}

export const DEFAULT_TUNING: ImportTuning = {
  catalogConcurrency: 2,
  imageConcurrency: 6,
  lotBatchSize: 100,
  minRequestIntervalMs: 100,
  maxAttempts: 5,
  maxImageBytes: 30 * 1024 * 1024,
  requestTimeoutMs: 60_000,
};

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const CODE = /^[a-z0-9_-]{1,80}$/;
const RIGHTS: RightsStatus[] = ["UNVERIFIED", "AUTHORIZED", "RESTRICTED", "REVOKED"];

export class ImportConfigError extends Error {}

export function parseTargets(raw: unknown): ImportTargets {
  const problems: string[] = [];
  const o = raw as Partial<ImportTargets> | null;
  if (!o || typeof o !== "object") throw new ImportConfigError("config must be an object");
  if (typeof o.provider !== "string" || !o.provider) problems.push("provider is required");
  if (!Array.isArray(o.houses) || o.houses.length === 0) problems.push("houses must be a non-empty array");
  const seen = new Set<string>();
  for (const [i, h] of (o.houses ?? []).entries()) {
    const at = `houses[${i}]`;
    if (!CODE.test(h?.code ?? "")) problems.push(`${at}.code is invalid`);
    if (!SLUG.test(h?.slug ?? "")) problems.push(`${at}.slug is invalid`);
    if (seen.has(h?.code)) problems.push(`${at}.code is duplicated`);
    seen.add(h?.code);
    if (typeof h?.timezone !== "string" || !isValidTimezone(h.timezone)) problems.push(`${at}.timezone is not an IANA zone`);
    if (h?.websiteUrl !== null && !/^https:\/\//.test(String(h?.websiteUrl))) problems.push(`${at}.websiteUrl must be https:// or null`);
    const r = h?.rights;
    if (!r || !RIGHTS.includes(r.status)) problems.push(`${at}.rights.status must be one of ${RIGHTS.join("|")}`);
    else {
      for (const k of ["allowText", "allowImages", "allowPublish"] as const) if (typeof r[k] !== "boolean") problems.push(`${at}.rights.${k} must be boolean`);
      if (r.status === "AUTHORIZED" && !(typeof r.reference === "string" && r.reference.trim().length >= 5)) problems.push(`${at}.rights.reference is required when AUTHORIZED`);
      if (r.status !== "AUTHORIZED" && (r.allowText || r.allowImages || r.allowPublish)) problems.push(`${at}.rights.allow* must be false unless AUTHORIZED`);
      if (r.allowPublish && !r.allowText) problems.push(`${at}.rights.allowPublish requires allowText`);
    }
  }
  if (problems.length) throw new ImportConfigError(`Invalid historical import config: ${problems.join("; ")}`);
  return o as ImportTargets;
}

export function loadTargets(file = defaultConfigPath()): ImportTargets {
  return parseTargets(JSON.parse(readFileSync(file, "utf8")));
}

export function defaultConfigPath(): string {
  return process.env.HISTORICAL_IMPORT_CONFIG ?? path.resolve(import.meta.dirname, "../../../../../config/historical-import.json");
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** What an import run may do for a house, with the human-readable blocker when it may not. */
export function rightsDecision(house: TargetHouse): { persistText: boolean; persistImages: boolean; publish: boolean; blockers: string[] } {
  const r = house.rights;
  const blockers: string[] = [];
  if (r.status !== "AUTHORIZED") blockers.push(`${house.code}: content reuse rights are ${r.status} — no recorded authorization from the auction house or the platform to copy catalogue texts/images into FIND`);
  else {
    if (!r.allowText) blockers.push(`${house.code}: authorization does not cover catalogue texts`);
    if (!r.allowImages) blockers.push(`${house.code}: authorization does not cover images (images will not be copied)`);
    if (!r.allowPublish) blockers.push(`${house.code}: authorization does not cover public display (records stay unpublished)`);
  }
  const ok = r.status === "AUTHORIZED";
  return { persistText: ok && r.allowText, persistImages: ok && r.allowText && r.allowImages, publish: ok && r.allowText && r.allowPublish, blockers };
}
