/**
 * Pure mapping of source records to FIND fields. No network, no database, no AI:
 * texts are preserved as published (only sanitized and whitespace-normalized), missing
 * values stay null, prices are converted exactly (no floats), results are never inferred.
 */
import { createHash } from "node:crypto";
import { normalizeLotNumber } from "@find/contracts";
import { langText } from "./bidspirit-feed.adapter.js";
import type { TargetHouse } from "./config.js";
import type { ExternalResult, ImportIssue, LangText, NormalizedAuction, NormalizedCatalog, NormalizedHouse, NormalizedLot, SourceHouseListing } from "./types.js";

/* ------------------------------- text --------------------------------- */

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

/**
 * Plain-text sanitizer for imported catalogue text. FIND stores plain text and renders it
 * escaped, so markup is converted (block tags → line breaks) and removed; control characters
 * are dropped; whitespace-only lines collapse into single paragraph breaks. Words, punctuation
 * and line structure are kept exactly.
 */
export function sanitizeText(input: string | null | undefined): string | null {
  if (input == null) return null;
  let s = String(input).replace(/\r\n?/g, "\n");
  if (/<[a-z!/][^>]*>/i.test(s)) {
    s = s
      .replace(/<(script|style|iframe|object|embed|template)[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h[1-6]|tr|blockquote)\s*>/gi, "\n\n")
      .replace(/<[^>]*>/g, "")
      .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (_, e: string) => ENTITIES[e] ?? "");
    // A second pass removes anything that decoded into markup ("&lt;script&gt;").
    s = s.replace(/<[^>]*>/g, "");
  }
  // eslint-disable-next-line no-control-regex -- deliberately stripping control characters
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B\uFEFF]/g, "");
  s = s
    .split("\n")
    // Source texts carry layout indentation around line breaks; it has no meaning in FIND.
    .map((line) => line.replace(/^[ \t\u00A0]+|[ \t\u00A0]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return s.length ? s : null;
}

export function sanitizeLang(text: LangText): LangText {
  const out: LangText = {};
  for (const [k, v] of Object.entries(text)) {
    const clean = sanitizeText(v);
    if (clean) out[k] = clean;
  }
  return out;
}

/** Preferred language first (FIND is Hebrew-first), then English, then anything. */
export function pick(text: LangText, order: readonly string[] = ["he", "en", "und"]): string | null {
  for (const lang of order) if (text[lang]) return text[lang]!;
  const first = Object.values(text).find(Boolean);
  return first ?? null;
}

/** Cuts at a word boundary and marks the cut; used only where a column is shorter than the source. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Display title for a lot without a published title: the first line of its own description. */
export function titleFromDescription(description: string | null, max = 140): string | null {
  if (!description) return null;
  const firstLine = description.split("\n").find((l) => l.trim())?.trim();
  return firstLine ? clip(firstLine, max) : null;
}

/* ------------------------------- money -------------------------------- */

export function currencyExponent(currency: string): number {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/**
 * Converts a source amount (major units, JSON number or decimal string) to integer minor units.
 * Returns null for missing values; throws for values that cannot be represented exactly.
 */
export function toMinor(value: unknown, currency: string): bigint | null {
  if (value === null || value === undefined || value === "") return null;
  const exp = currencyExponent(currency);
  let text: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) throw new Error(`Invalid amount ${value}`);
    if (Number.isInteger(value)) {
      if (!Number.isSafeInteger(value)) throw new Error(`Amount too large ${value}`);
      return BigInt(value) * 10n ** BigInt(exp);
    }
    text = value.toFixed(exp);
    if (Number(text) !== value) throw new Error(`Amount ${value} has more precision than ${currency} allows`);
  } else if (typeof value === "string") {
    text = value.trim();
  } else throw new Error(`Invalid amount type ${typeof value}`);
  const m = /^(\d{1,15})(?:\.(\d+))?$/.exec(text);
  if (!m) throw new Error(`Invalid amount "${text}"`);
  const frac = m[2] ?? "";
  if (frac.length > exp && /[^0]/.test(frac.slice(exp))) throw new Error(`Amount ${text} has more precision than ${currency} allows`);
  return BigInt(m[1]!) * 10n ** BigInt(exp) + BigInt((frac + "0".repeat(exp)).slice(0, exp) || "0");
}

/* -------------------------------- time -------------------------------- */

/** "2026-02-03" + "20:00" in `timeZone` → UTC instant. */
export function zonedToUtc(date: string, time: string | null, timeZone: string): Date {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!dm) throw new Error(`Invalid date "${date}"`);
  const tm = /^(\d{1,2}):(\d{2})/.exec(time ?? "00:00") ?? ["", "0", "0"];
  const wall = Date.UTC(+dm[1]!, +dm[2]! - 1, +dm[3]!, +tm[1]!, +tm[2]!);
  const offsetAt = (instant: number) => {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
        .formatToParts(new Date(instant))
        .map((p) => [p.type, p.value]),
    );
    return Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!) - instant;
  };
  let utc = wall - offsetAt(wall);
  utc = wall - offsetAt(utc); // second pass settles DST transitions
  return new Date(utc);
}

/* ------------------------------- hashing ------------------------------ */

function canonical(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

export function dataHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

/* ------------------------------- results ------------------------------ */

const ENDED_STATES = new Set(["ENDED", "ARCHIVED"]);

/**
 * Source result → FIND result. "sold:false" is an explicit source statement only once the sale
 * has ended; a missing price never turns a sold lot into an unsold one and is never invented.
 */
export function mapResult(lot: Record<string, unknown>, catalogState: string, currency: string, soldPricesHidden: boolean): NormalizedLot["result"] {
  const base = { soldPriceMinor: null, soldPriceBasis: null, soldAt: null, bidCount: null } as const;
  if (lot.removedFromAuction === true) return { ...base, status: "WITHDRAWN", lotStatus: "WITHDRAWN" };
  if (lot.sold === true) {
    const price = soldPricesHidden ? null : toMinor(lot.soldPrice, currency);
    return { ...base, status: "SOLD", lotStatus: "SOLD", soldPriceMinor: price, soldPriceBasis: price === null ? null : "UNSPECIFIED" };
  }
  if (lot.sold === false && ENDED_STATES.has(catalogState)) return { ...base, status: "UNSOLD", lotStatus: "UNSOLD" };
  return { ...base, status: "RESULT_UNKNOWN" satisfies ExternalResult, lotStatus: "QUEUED" };
}

/* -------------------------------- house ------------------------------- */

export function normalizeHouse(listing: SourceHouseListing, target: TargetHouse, provider: string): NormalizedHouse {
  const name = target.displayName.he ?? pick(listing.house.name) ?? target.code;
  const currencies = listing.catalogs.map((c) => c.currency).filter((c): c is string => !!c && /^[A-Z]{3}$/.test(c));
  const body = {
    sourceHouseId: listing.house.code,
    slug: target.slug,
    name: clip(name, 160),
    countryCode: listing.house.country && /^[A-Z]{2}$/.test(listing.house.country) ? listing.house.country : null,
    timezone: target.timezone,
    websiteUrl: target.websiteUrl,
    defaultCurrency: currencies[0] ?? "USD",
    sourceUrl: listing.house.url?.startsWith("https://") ? listing.house.url : null,
    sourceContent: { provider, name: listing.house.name, address: listing.house.address, region: listing.house.region, displayName: target.displayName },
  };
  return { ...body, hash: dataHash(body) };
}

/* ------------------------------ catalogue ----------------------------- */

const AUCTION_NUMBER = /^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/;

export function auctionNumberFrom(raw: string | null, part: string | null): string | null {
  if (!raw) return null;
  let n = raw.trim();
  if (!AUCTION_NUMBER.test(n)) {
    const digits = n.match(/\d+/g);
    n = digits && digits.length === 1 ? digits[0]! : "";
  }
  if (!n) return null;
  if (part && /^[A-Za-z0-9]{1,3}$/.test(part)) n = `${n}-${part}`;
  return AUCTION_NUMBER.test(n) ? n : null;
}

const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const asStr = (v: unknown): string | null => (typeof v === "string" && v ? v : typeof v === "number" ? String(v) : null);

export function normalizeCatalog(document: unknown, ctx: { houseCode: string; provider: string; timezone: string; catalogKey: string }): NormalizedCatalog {
  const doc = asRecord(document);
  const cat = asRecord(doc.catalog);
  const lotsRaw = Array.isArray(doc.lots) ? (doc.lots as unknown[]) : null;
  const ref = `${ctx.houseCode}/${ctx.catalogKey}`;
  const issues: ImportIssue[] = [];
  if (asStr(cat.key) !== ctx.catalogKey || !lotsRaw) throw new Error(`Catalogue document ${ref} has an unexpected shape`);

  const state = asStr(cat.state) ?? "UNKNOWN";
  const currency = asStr(cat.currency) ?? "";
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error(`Catalogue ${ref} has no valid currency`);
  const date = asStr(cat.date);
  if (!date) throw new Error(`Catalogue ${ref} has no date`);
  const time = asStr(cat.time);
  const startsAt = zonedToUtc(date, time, ctx.timezone);
  const endRaw = asStr(cat.endTime);
  const endTime = endRaw ? new Date(endRaw) : null;
  const endsAt = endTime && !Number.isNaN(endTime.getTime()) && endTime > startsAt ? endTime : null;
  const timed = cat.timedAuction === true;
  if (timed && !endsAt) issues.push({ kind: "AUCTION", sourceRef: ref, code: "TIMED_WITHOUT_END", message: "Timed auction without a usable end time; stored as LIVE" });

  const name = sanitizeLang(langText(cat.name));
  const part = asStr(cat.part);
  const rawNumber = asStr(cat.number);
  const auctionNumber = auctionNumberFrom(rawNumber, part);
  if (rawNumber && !auctionNumber) issues.push({ kind: "AUCTION", sourceRef: ref, code: "AUCTION_NUMBER_UNSUPPORTED", message: `Auction number "${rawNumber}" kept in source metadata only` });
  const namedTitle = pick(name);
  const title = namedTitle ? clip(namedTitle, 200) : auctionNumber ? `מכירה ${rawNumber ?? auctionNumber}` : `קטלוג ${ctx.catalogKey}`;
  const shortDetails = sanitizeLang(langText(cat.shortDetails));
  const collection = sanitizeLang(langText(cat.collectionHours));
  const address = sanitizeLang(langText(cat.address));
  const location = pick(address);
  const premium = typeof cat.buyersPremiumPercent === "number" && cat.buyersPremiumPercent >= 0 && cat.buyersPremiumPercent <= 100 ? Math.round(cat.buyersPremiumPercent * 100) : 0;
  const slugNumber = (auctionNumber ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

  const auctionBody = {
    sourceAuctionId: ctx.catalogKey,
    slug: `${slugNumber ? `sale-${slugNumber}` : "catalog"}-${ctx.catalogKey}`,
    auctionNumber,
    title,
    description: pick(shortDetails),
    format: timed && endsAt ? ("TIMED" as const) : ("LIVE" as const),
    startsAt,
    endsAt,
    timezone: ctx.timezone,
    currency,
    location: location && location.length <= 200 ? location : null,
    buyerPremiumBps: premium,
    collectionInfo: pick(collection),
    declaredLotCount: typeof cat.lotsCount === "number" ? cat.lotsCount : null,
    sourceUrl: asStr(cat.url)?.startsWith("https://") ? asStr(cat.url) : null,
    sourceState: state,
    sourceContent: {
      provider: ctx.provider,
      name,
      titleDerived: !namedTitle,
      rawNumber,
      part,
      date,
      time,
      endTime: endRaw,
      unknownExactDate: cat.unknownExactDate === true,
      shortDetails,
      collectionHours: collection,
      displayHours: sanitizeLang(langText(cat.displayHours)),
      address,
      buyersPremiumPercent: cat.buyersPremiumPercent ?? null,
      itemsPriceIncludesVat: cat.itemsPriceIncludesVat ?? null,
      soldPricesHidden: cat.soldPricesHidden === true,
      startPricesHidden: cat.startPricesHidden === true,
      contentType: asStr(cat.contentType),
      catalogOnly: cat.catalogOnly === true,
      sourceLastUpdate: asStr(cat.lastUpdate),
    },
  };
  const auction: NormalizedAuction = { ...auctionBody, hash: dataHash(auctionBody) };

  const soldHidden = cat.soldPricesHidden === true;
  const lots: NormalizedLot[] = [];
  const seenNumbers = new Set<string>();
  const languages = new Set<string>();
  let order = 0;
  for (const item of lotsRaw) {
    const l = asRecord(item);
    const id = asStr(l.id);
    const lotRef = `${ref}/${id ?? "?"}`;
    if (!id || !/^[0-9A-Za-z_-]{1,80}$/.test(id)) {
      issues.push({ kind: "LOT", sourceRef: lotRef, code: "LOT_ID_MISSING", message: "Lot without a stable source id skipped" });
      continue;
    }
    const rawNumber = asStr(l.lotNumber) ?? "";
    const lotNumber = normalizeLotNumber(rawNumber);
    if (!lotNumber) {
      issues.push({ kind: "LOT", sourceRef: lotRef, code: "LOT_NUMBER_UNSUPPORTED", message: `Lot number "${rawNumber}" does not fit the FIND lot-number format` });
      continue;
    }
    if (seenNumbers.has(lotNumber)) {
      issues.push({ kind: "LOT", sourceRef: lotRef, code: "LOT_NUMBER_DUPLICATE", message: `Lot number ${lotNumber} appears twice in the catalogue` });
      continue;
    }
    seenNumbers.add(lotNumber);
    try {
      const texts = {
        title: sanitizeLang(langText(l.title)),
        description: sanitizeLang(langText(l.description)),
        conditionReport: sanitizeLang(langText(l.conditionReport)),
        details: sanitizeLang(langText(l.details)),
        artist: sanitizeLang(langText(l.artist)),
      };
      for (const t of Object.values(texts)) for (const k of Object.keys(t)) languages.add(k);
      const description = pick(texts.description);
      const publishedTitle = pick(texts.title);
      const derived = publishedTitle ? null : titleFromDescription(description);
      const title = publishedTitle ? clip(publishedTitle, 250) : derived ?? `פריט ${lotNumber}`;
      const images = (Array.isArray(l.images) ? l.images : []).filter((u): u is string => typeof u === "string" && u.startsWith("https://"));
      if (images.length === 0) issues.push({ kind: "LOT", sourceRef: lotRef, code: "LOT_WITHOUT_IMAGES", message: "Source lot has no images" });
      const category = langText(l.category);
      const lotBody = {
        sourceLotId: id,
        lotNumber,
        sortOrder: order,
        title,
        subtitle: pick(texts.artist) ? clip(pick(texts.artist)!, 250) : null,
        description: [description, pick(texts.details)].filter(Boolean).join("\n\n") || null,
        conditionReport: pick(texts.conditionReport),
        tags: (Array.isArray(l.tags) ? l.tags : []).filter((t): t is string => typeof t === "string" && t.length <= 60).slice(0, 20),
        sourceCategory: Object.keys(category).length ? category : null,
        startingPriceMinor: cat.startPricesHidden === true ? 0n : (toMinor(l.startPrice, currency) ?? 0n),
        estimateLowMinor: toMinor(l.estimateMin, currency),
        estimateHighMinor: toMinor(l.estimateMax, currency),
        result: mapResult(l, state, currency, soldHidden),
        images: images.map((url, position) => ({ url, position })),
        sourceUrl: asStr(l.url)?.startsWith("https://") ? asStr(l.url) : null,
        sourceContent: {
          provider: ctx.provider,
          texts,
          titleDerived: !publishedTitle,
          rawLotNumber: rawNumber,
          category,
          tags: Array.isArray(l.tags) ? l.tags : [],
          textCase: asStr(l.textCase),
          estimate: asStr(l.estimate),
          startPriceHidden: cat.startPricesHidden === true,
          soldPrice: typeof l.soldPrice === "number" ? l.soldPrice : null,
          soldDate: asStr(l.soldDate),
          directSalePrice: typeof l.directSalePrice === "number" ? l.directSalePrice : null,
          fullPriceVat: typeof l.fullPriceVat === "boolean" ? l.fullPriceVat : null,
          buyersPremiumPercent: typeof l.buyersPremiumPercent === "number" ? l.buyersPremiumPercent : null,
          internalCatalogNumber: asStr(l.internalCatalogNumber),
          videoUrl: asStr(l.videoUrl),
          removedFromAuction: l.removedFromAuction === true,
          sourceLastUpdate: asStr(l.lastUpdate),
        },
      };
      if (lotBody.estimateLowMinor !== null && lotBody.estimateHighMinor !== null && lotBody.estimateLowMinor > lotBody.estimateHighMinor) {
        issues.push({ kind: "LOT", sourceRef: lotRef, code: "ESTIMATE_RANGE_INVERTED", message: "Estimate low > high; estimates not stored" });
        lotBody.estimateLowMinor = null;
        lotBody.estimateHighMinor = null;
      }
      const soldDate = asStr(l.soldDate);
      if (lotBody.result.status === "SOLD" && soldDate && /^\d{4}-\d{2}-\d{2}$/.test(soldDate)) lotBody.result = { ...lotBody.result, soldAt: zonedToUtc(soldDate, null, ctx.timezone) };
      if (lotBody.result.status === "SOLD" && lotBody.result.soldPriceMinor === null) issues.push({ kind: "LOT", sourceRef: lotRef, code: "SOLD_PRICE_NOT_PUBLISHED", message: "Sold without a published price" });
      lots.push({ ...lotBody, hash: dataHash(lotBody) });
      order++;
    } catch (error) {
      issues.push({ kind: "LOT", sourceRef: lotRef, code: "LOT_INVALID", message: (error as Error).message.slice(0, 500) });
    }
  }
  return { auction, lots, issues, sourceLotCount: lotsRaw.length, languages: [...languages].sort() };
}
