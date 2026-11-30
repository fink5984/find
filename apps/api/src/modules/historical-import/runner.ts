/**
 * Orchestrates historical imports: discovery (manifest), dry run, import, resume, retries.
 * Streams one catalogue at a time (never the whole archive in memory), commits per auction /
 * lot batch, checkpoints each finished auction, and stops cleanly on SIGINT/SIGTERM.
 */
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { PrismaClient } from "@find/db";
import type { StorageDriver } from "../media/storage.js";
import { mapCategory } from "./category-mapper.js";
import { rightsDecision, type ImportTargets, type ImportTuning, type TargetHouse } from "./config.js";
import { JobTracker, type JobStatus } from "./jobs.js";
import { HistoricalMediaImporter, Semaphore, type ImageFetcher, type MediaStats } from "./media-importer.js";
import { normalizeCatalog, normalizeHouse, pick } from "./normalize.js";
import { persistCatalog, PersistError, upsertHouse, type PersistContext } from "./persist.js";
import type { ImportIssue, LangText, NormalizedCatalog, SourceAdapter, SourceCatalogRef, SourceHouseListing } from "./types.js";

export type Log = (level: "info" | "warn" | "error", msg: string, data?: Record<string, unknown>) => void;

export interface RunnerDeps {
  prisma: PrismaClient;
  storage: StorageDriver | null;
  adapter: SourceAdapter;
  targets: ImportTargets;
  tuning: ImportTuning;
  outDir: string;
  log: Log;
  fetchImage: ImageFetcher;
  now?: () => Date;
}

const COMPLETED_STATES = new Set(["ENDED", "ARCHIVED"]);

export interface ManifestAuction {
  house: string;
  sourceAuctionId: string;
  auctionNumber: string | null;
  part: string | null;
  title: LangText;
  date: string | null;
  time: string | null;
  sourceState: string | null;
  catalogUrl: string | null;
  languages: string[];
  expectedLotCount: number | null;
  lotsInDocument: number | null;
  soldLots: number | null;
  imageCount: number | null;
  etag: string | null;
  sourceLastUpdate: string | null;
  dataSources: string[];
  authorizationStatus: string;
  discoveryStatus: "DISCOVERED" | "EXCLUDED_NOT_COMPLETED" | "EXCLUDED_NOT_AUCTION" | "FETCH_FAILED";
  error?: string;
}

export interface ManifestHouse {
  code: string;
  slug: string;
  name: LangText;
  sourceUrl: string | null;
  country: string | null;
  discoveryUrls: string[];
  rights: TargetHouse["rights"];
  catalogsListed: number;
  auctions: ManifestAuction[];
}

export interface Manifest {
  schema: "find-historical-manifest/1";
  generatedAt: string;
  provider: string;
  retrievalMethod: string;
  houses: ManifestHouse[];
}

/** Measured dry-run statistics for one house (nothing is written). */
export interface DryRunTally {
  house: string;
  catalogsListed: number;
  completedAuctions: number;
  excludedAuctions: number;
  fetchFailures: number;
  lotsInSource: number;
  lotsValid: number;
  lotsSkipped: number;
  results: Record<"SOLD" | "UNSOLD" | "WITHDRAWN" | "CANCELLED" | "RESULT_UNKNOWN", number>;
  soldWithPublishedPrice: number;
  soldPriceTotalMinor: bigint;
  imagesExpected: number;
  lotsWithoutImages: number;
  titlesDerivedFromDescription: number;
  lotsWithoutDescription: number;
  lotsWithEstimate: number;
  lotsCategorized: number;
  languages: Record<string, number>;
  issuesByCode: Record<string, number>;
  dateRange: [string | null, string | null];
  currencies: Record<string, number>;
  rights: { status: string; persistText: boolean; copyImages: boolean; publish: boolean; blockers: string[] };
}

/** Runs `fn` over items with at most `limit` in flight; stops scheduling when `stop()` is true. */
export async function forEachLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>, stop: () => boolean = () => false): Promise<void> {
  const queue = [...items];
  const workers = Array.from({ length: Math.max(1, Math.min(limit, queue.length)) }, async () => {
    for (let item = queue.shift(); item !== undefined && !stop(); item = queue.shift()) await fn(item);
  });
  await Promise.all(workers);
}

const errText = (e: unknown) => (e instanceof Error ? `${(e as { code?: string }).code ?? e.name}: ${e.message}` : String(e)).slice(0, 900);

export class HistoricalImportRunner {
  private stopping = false;

  constructor(private readonly deps: RunnerDeps) {}

  /** Graceful shutdown: finish the current lot batch, checkpoint, exit. */
  stop(): void {
    this.stopping = true;
  }

  get stopped(): boolean {
    return this.stopping;
  }

  selectHouses(codes: string[]): TargetHouse[] {
    const all = this.deps.targets.houses;
    if (codes.length === 1 && codes[0] === "all") return all;
    return codes.map((code) => {
      const house = all.find((h) => h.code === code || h.slug === code);
      if (!house) throw new Error(`Unknown house "${code}". Configured targets: ${all.map((h) => h.code).join(", ")} (unrelated houses are never imported)`);
      return house;
    });
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private async writeJson(name: string, value: unknown): Promise<string> {
    await mkdir(this.deps.outDir, { recursive: true });
    const file = path.join(this.deps.outDir, name);
    await writeFile(file, `${JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)}\n`, "utf8");
    return file;
  }

  /* ------------------------------ discovery ----------------------------- */

  async discover(codes: string[]): Promise<{ manifest: Manifest; file: string; jobId: string }> {
    const houses = this.selectHouses(codes);
    const { adapter, prisma, tuning, log } = this.deps;
    const job = await JobTracker.start(prisma, { batchId: randomUUID(), command: "discover", provider: adapter.provider, houseCodes: houses.map((h) => h.code), dryRun: true });
    const manifest: Manifest = { schema: "find-historical-manifest/1", generatedAt: this.now().toISOString(), provider: adapter.provider, retrievalMethod: adapter.retrievalMethod, houses: [] };
    let status: JobStatus = "COMPLETED";
    try {
      for (const house of houses) {
        const listing = await adapter.listHouse(house.code);
        const entry: ManifestHouse = { code: house.code, slug: house.slug, name: listing.house.name, sourceUrl: listing.house.url, country: listing.house.country, discoveryUrls: house.discoveryUrls, rights: house.rights, catalogsListed: listing.catalogs.length, auctions: [] };
        log("info", "discover_house", { house: house.code, catalogs: listing.catalogs.length });
        await forEachLimit(listing.catalogs, tuning.catalogConcurrency, async (ref) => {
          const a = await this.describeCatalog(house, ref);
          entry.auctions.push(a);
          if (a.discoveryStatus === "DISCOVERED") {
            job.add("auctionsDiscovered");
            job.add("lotsDiscovered", a.lotsInDocument ?? 0);
          } else job.add("recordsSkipped");
          if (a.discoveryStatus === "FETCH_FAILED") {
            status = "COMPLETED_WITH_ERRORS";
            await job.issues([{ kind: "AUCTION", sourceRef: `${house.code}/${ref.key}`, code: "FETCH_FAILED", message: a.error ?? "fetch failed" }]);
          }
        }, () => this.stopping);
        entry.auctions.sort((x, y) => (x.date ?? "").localeCompare(y.date ?? "") || x.sourceAuctionId.localeCompare(y.sourceAuctionId));
        manifest.houses.push(entry);
        await job.checkpoint(house.code);
      }
      if (this.stopping) status = "INTERRUPTED";
      const file = await this.writeJson("manifest.json", manifest);
      await job.finish(status);
      return { manifest, file, jobId: job.id };
    } catch (error) {
      await job.finish("FAILED", errText(error));
      throw error;
    }
  }

  private async describeCatalog(house: TargetHouse, ref: SourceCatalogRef): Promise<ManifestAuction> {
    const base: ManifestAuction = {
      house: house.code,
      sourceAuctionId: ref.key,
      auctionNumber: ref.number,
      part: null,
      title: ref.name,
      date: ref.date,
      time: ref.time,
      sourceState: ref.state,
      catalogUrl: ref.url,
      languages: [],
      expectedLotCount: ref.lotsCount,
      lotsInDocument: null,
      soldLots: ref.soldLots,
      imageCount: null,
      etag: null,
      sourceLastUpdate: null,
      dataSources: [this.deps.adapter.provider],
      authorizationStatus: house.rights.status,
      discoveryStatus: "DISCOVERED",
    };
    if (ref.type !== "auction") return { ...base, discoveryStatus: "EXCLUDED_NOT_AUCTION" };
    try {
      const fetched = await this.deps.adapter.fetchCatalog(house.code, ref.key);
      if (fetched.notModified) return base;
      const doc = fetched.document as { catalog?: Record<string, unknown>; lots?: Record<string, unknown>[] };
      const cat = doc.catalog ?? {};
      const lots = Array.isArray(doc.lots) ? doc.lots : [];
      const langs = new Set<string>();
      let images = 0;
      for (const l of lots) {
        for (const f of ["title", "description"]) for (const k of Object.keys((l[f] as object) ?? {})) if (/^[a-z]{2}$/.test(k)) langs.add(k);
        images += Array.isArray(l.images) ? l.images.length : 0;
      }
      const state = typeof cat.state === "string" ? cat.state : ref.state;
      return {
        ...base,
        auctionNumber: typeof cat.number === "string" ? cat.number : base.auctionNumber,
        part: typeof cat.part === "string" || typeof cat.part === "number" ? String(cat.part) : null,
        title: (cat.name as LangText) ?? base.title,
        sourceState: state,
        expectedLotCount: typeof cat.lotsCount === "number" ? cat.lotsCount : base.expectedLotCount,
        lotsInDocument: lots.length,
        soldLots: lots.filter((l) => l.sold === true).length,
        imageCount: images,
        languages: [...langs].sort(),
        etag: fetched.etag,
        sourceLastUpdate: typeof cat.lastUpdate === "string" ? cat.lastUpdate : null,
        discoveryStatus: state && COMPLETED_STATES.has(state) ? "DISCOVERED" : "EXCLUDED_NOT_COMPLETED",
      };
    } catch (error) {
      return { ...base, discoveryStatus: "FETCH_FAILED", error: errText(error) };
    }
  }

  /* ------------------------------- dry run ------------------------------ */

  async dryRun(codes: string[], opts: { auctionKey?: string } = {}): Promise<{ report: { houses: DryRunTally[]; rightsBlockers: readonly string[] } & Record<string, unknown>; file: string; jobId: string }> {
    const houses = this.selectHouses(codes);
    const { adapter, prisma, tuning, log } = this.deps;
    const job = await JobTracker.start(prisma, { batchId: randomUUID(), command: "dry-run", provider: adapter.provider, houseCodes: houses.map((h) => h.code), dryRun: true });
    const reports: DryRunTally[] = [];
    try {
      for (const house of houses) {
        const decision = rightsDecision(house);
        decision.blockers.forEach((b) => job.blocker(b));
        const listing = await adapter.listHouse(house.code);
        const r: DryRunTally = {
          house: house.code,
          catalogsListed: listing.catalogs.length,
          completedAuctions: 0,
          excludedAuctions: 0,
          fetchFailures: 0,
          lotsInSource: 0,
          lotsValid: 0,
          lotsSkipped: 0,
          results: { SOLD: 0, UNSOLD: 0, WITHDRAWN: 0, CANCELLED: 0, RESULT_UNKNOWN: 0 },
          soldWithPublishedPrice: 0,
          soldPriceTotalMinor: 0n,
          imagesExpected: 0,
          lotsWithoutImages: 0,
          titlesDerivedFromDescription: 0,
          lotsWithoutDescription: 0,
          lotsWithEstimate: 0,
          lotsCategorized: 0,
          languages: {},
          issuesByCode: {},
          dateRange: [null, null],
          currencies: {},
          rights: { status: house.rights.status, persistText: decision.persistText, copyImages: decision.persistImages, publish: decision.publish, blockers: decision.blockers },
        };
        const slugs = new Set((await prisma.category.findMany({ select: { slug: true } })).map((c) => c.slug));
        const targets = listing.catalogs.filter((c) => !opts.auctionKey || c.key === opts.auctionKey);
        await forEachLimit(targets, tuning.catalogConcurrency, async (ref) => {
          const ar = `${house.code}/${ref.key}`;
          try {
            if (ref.type !== "auction") {
              r.excludedAuctions++;
              return;
            }
            const fetched = await adapter.fetchCatalog(house.code, ref.key);
            if (fetched.notModified) return;
            const cat = normalizeCatalog(fetched.document, { houseCode: house.code, provider: adapter.provider, timezone: house.timezone, catalogKey: ref.key });
            if (!COMPLETED_STATES.has(cat.auction.sourceState)) {
              r.excludedAuctions++;
              return;
            }
            r.completedAuctions++;
            job.add("auctionsDiscovered");
            this.tally(r, cat, slugs);
            job.add("lotsDiscovered", cat.sourceLotCount);
            await job.issues(cat.issues);
          } catch (error) {
            r.fetchFailures++;
            await job.issues([{ kind: "AUCTION", sourceRef: ar, code: "DRY_RUN_FAILED", message: errText(error) }]);
          }
        }, () => this.stopping);
        log("info", "dry_run_house", { house: house.code, auctions: r.completedAuctions, lots: r.lotsValid });
        reports.push(r);
        await job.checkpoint(house.code);
      }
      const report = { schema: "find-historical-dry-run/1", generatedAt: this.now().toISOString(), provider: adapter.provider, retrievalMethod: adapter.retrievalMethod, writesPerformed: "none (tracking rows only)", houses: reports, rightsBlockers: job.rightsBlockers };
      const file = await this.writeJson(`dry-run-${this.now().toISOString().replace(/[:.]/g, "-")}.json`, report);
      await job.finish(this.stopping ? "INTERRUPTED" : "COMPLETED");
      return { report, file, jobId: job.id };
    } catch (error) {
      await job.finish("FAILED", errText(error));
      throw error;
    }
  }

  private tally(r: DryRunTally, cat: NormalizedCatalog, slugs: ReadonlySet<string>): void {
    const date = cat.auction.sourceContent.date as string;
    if (!r.dateRange[0] || date < r.dateRange[0]) r.dateRange[0] = date;
    if (!r.dateRange[1] || date > r.dateRange[1]) r.dateRange[1] = date;
    r.currencies[cat.auction.currency] = (r.currencies[cat.auction.currency] ?? 0) + 1;
    r.lotsInSource += cat.sourceLotCount;
    r.lotsValid += cat.lots.length;
    r.lotsSkipped += cat.sourceLotCount - cat.lots.length;
    for (const issue of cat.issues) r.issuesByCode[issue.code] = (r.issuesByCode[issue.code] ?? 0) + 1;
    for (const l of cat.lots) {
      r.results[l.result.status]++;
      if (l.result.soldPriceMinor !== null) {
        r.soldWithPublishedPrice++;
        r.soldPriceTotalMinor += l.result.soldPriceMinor;
      }
      r.imagesExpected += l.images.length;
      if (!l.images.length) r.lotsWithoutImages++;
      if (l.sourceContent.titleDerived) r.titlesDerivedFromDescription++;
      if (!l.description) r.lotsWithoutDescription++;
      if (l.estimateLowMinor !== null || l.estimateHighMinor !== null) r.lotsWithEstimate++;
      if (mapCategory(l.sourceCategory, slugs)) r.lotsCategorized++;
      const texts = l.sourceContent.texts as Record<string, LangText>;
      const langs = new Set(Object.values(texts).flatMap((t) => Object.keys(t)));
      for (const lang of langs) r.languages[lang] = (r.languages[lang] ?? 0) + 1;
    }
  }

  /* -------------------------------- import ------------------------------ */

  async import(codes: string[], opts: { auctionKey?: string; batchId?: string; onlyAuctions?: Set<string>; command?: string } = {}): Promise<{ jobId: string; batchId: string; status: JobStatus; counters: JobTracker["counters"]; blockers: readonly string[]; issues: number }> {
    const houses = this.selectHouses(codes);
    const { adapter, prisma, tuning, log } = this.deps;
    const batchId = opts.batchId ?? randomUUID();
    const done = opts.batchId && !opts.onlyAuctions ? await JobTracker.completedInBatch(prisma, batchId) : new Set<string>();
    const job = await JobTracker.start(prisma, { batchId, command: opts.command ?? (opts.batchId ? "resume" : "import"), provider: adapter.provider, houseCodes: houses.map((h) => h.code), dryRun: false });
    let failures = 0;
    let blockedHouses = 0;
    const semaphore = new Semaphore(tuning.imageConcurrency);
    const media = this.deps.storage ? new HistoricalMediaImporter(prisma, this.deps.storage, this.deps.fetchImage, semaphore, batchId) : null;
    try {
      for (const house of houses) {
        if (this.stopping) break;
        const decision = rightsDecision(house);
        decision.blockers.forEach((b) => job.blocker(b));
        if (!decision.persistText) {
          blockedHouses++;
          await job.issues([{ kind: "HOUSE", sourceRef: house.code, code: "RIGHTS_NOT_AUTHORIZED", message: decision.blockers.join("; ").slice(0, 900) }]);
          log("warn", "house_blocked", { house: house.code, rights: house.rights.status });
          continue;
        }
        const listing: SourceHouseListing = await adapter.listHouse(house.code);
        const ctx: PersistContext = { prisma, provider: adapter.provider, batchId, now: this.now(), publish: decision.publish, rightsStatus: house.rights.status, rightsReference: house.rights.reference, lotBatchSize: tuning.lotBatchSize };
        const houseRow = await upsertHouse(ctx, normalizeHouse(listing, house, adapter.provider));
        const categoryIds = new Map((await prisma.category.findMany({ select: { id: true, slug: true } })).map((c) => [c.slug, c.id]));
        const slugs = new Set(categoryIds.keys());
        const refs = listing.catalogs.filter((c) => {
          const key = `${house.code}/${c.key}`;
          if (opts.auctionKey && c.key !== opts.auctionKey) return false;
          if (opts.onlyAuctions && !opts.onlyAuctions.has(key)) return false;
          if (done.has(key)) {
            job.add("duplicatesPrevented");
            return false;
          }
          return c.type === "auction";
        });
        if (opts.auctionKey && refs.length === 0 && !done.has(`${house.code}/${opts.auctionKey}`)) throw new Error(`Auction ${opts.auctionKey} is not listed for ${house.code}`);

        await forEachLimit(refs, tuning.catalogConcurrency, async (ref) => {
          const ar = `${house.code}/${ref.key}`;
          try {
            const fetched = await adapter.fetchCatalog(house.code, ref.key);
            if (fetched.notModified) return;
            const cat = normalizeCatalog(fetched.document, { houseCode: house.code, provider: adapter.provider, timezone: house.timezone, catalogKey: ref.key });
            if (!COMPLETED_STATES.has(cat.auction.sourceState)) {
              job.add("recordsSkipped");
              await job.issues([{ kind: "AUCTION", sourceRef: ar, code: "AUCTION_NOT_COMPLETED", message: `Source state ${cat.auction.sourceState}: upcoming/active auctions are never imported` }]);
              return;
            }
            job.add("auctionsDiscovered");
            job.add("lotsDiscovered", cat.sourceLotCount);
            job.add("recordsSkipped", cat.sourceLotCount - cat.lots.length);
            const saved = await persistCatalog(ctx, { id: houseRow.id, code: house.code }, cat, fetched.etag, (lot) => {
              const slug = mapCategory(lot.sourceCategory, slugs);
              return slug ? (categoryIds.get(slug) ?? null) : null;
            }, () => this.stopping);
            job.add("auctionsImported");
            if (!saved.auctionCreated && !saved.auctionChanged) job.add("duplicatesPrevented");
            job.add("lotsImported", saved.lotsCreated + saved.lotsUpdated + saved.lotsUnchanged);
            job.add("duplicatesPrevented", saved.lotsUnchanged);
            job.add("resultsImported", saved.resultsStored);
            const issues: ImportIssue[] = [...cat.issues, ...saved.issues];

            if (decision.persistImages && media) {
              const stats: MediaStats = { imported: 0, reused: 0, failed: 0, bytesStored: 0 };
              const byId = new Map(cat.lots.map((l) => [l.sourceLotId, l]));
              await forEachLimit(saved.lots.filter((l) => !l.imagesInSync && l.images.length), tuning.imageConcurrency, async (lotRef) => {
                const lot = byId.get(lotRef.sourceLotId)!;
                await media.syncLot(houseRow.id, { id: lotRef.id, ref: `${ar}/${lotRef.sourceLotId}`, altText: lot.title }, lot.images, stats, issues);
              }, () => this.stopping);
              job.add("imagesImported", stats.imported);
              job.add("imagesFailed", stats.failed);
              job.add("duplicatesPrevented", stats.reused + saved.lots.filter((l) => l.imagesInSync).reduce((n, l) => n + l.images.length, 0));
              job.add("bytesStored", stats.bytesStored);
              if (this.stopping) throw new PersistError("INTERRUPTED", "Stopped during image import");
            }
            await job.issues(issues);
            await job.checkpoint(ar);
            log("info", "auction_imported", { auction: ar, lots: saved.lots.length, created: saved.lotsCreated, updated: saved.lotsUpdated, unchanged: saved.lotsUnchanged, issues: issues.length });
          } catch (error) {
            if (error instanceof PersistError && error.code === "INTERRUPTED") return;
            failures++;
            log("error", "auction_failed", { auction: ar, error: errText(error) });
            await job.issues([{ kind: "AUCTION", sourceRef: ar, code: error instanceof PersistError ? error.code : "AUCTION_FAILED", message: errText(error) }]);
          }
        }, () => this.stopping);
      }
      const status: JobStatus = this.stopping ? "INTERRUPTED" : blockedHouses === houses.length ? "BLOCKED" : failures || job.counters.imagesFailed || blockedHouses ? "COMPLETED_WITH_ERRORS" : "COMPLETED";
      await job.finish(status);
      return { jobId: job.id, batchId, status, counters: job.counters, blockers: job.rightsBlockers, issues: job.issueCount };
    } catch (error) {
      await job.finish("FAILED", errText(error));
      throw error;
    }
  }

  /** Re-imports auctions that have unresolved AUCTION/LOT issues in the batch. */
  async retryFailed(batchId: string): Promise<Awaited<ReturnType<HistoricalImportRunner["import"]>> | null> {
    const { prisma } = this.deps;
    const open = await prisma.historicalImportIssue.findMany({ where: { batchId, resolvedAt: null, kind: { in: ["AUCTION", "LOT"] }, code: { notIn: ["AUCTION_NOT_COMPLETED", "LOT_NUMBER_UNSUPPORTED", "LOT_WITHOUT_IMAGES", "SOLD_PRICE_NOT_PUBLISHED"] } }, select: { id: true, sourceRef: true } });
    if (!open.length) return null;
    const auctions = new Set(open.map((i) => i.sourceRef.split("/").slice(0, 2).join("/")));
    const houses = [...new Set([...auctions].map((a) => a.split("/")[0]!))];
    // Superseded by the retry run: failures that persist are recorded again as new issues.
    await prisma.historicalImportIssue.updateMany({ where: { id: { in: open.map((i) => i.id) } }, data: { resolvedAt: this.now(), attempts: { increment: 1 } } });
    return this.import(houses, { batchId, onlyAuctions: auctions, command: "retry-failed" });
  }

  /** Re-runs the image step for lots with unresolved IMAGE issues (no source re-fetch needed). */
  async retryImages(batchId: string): Promise<{ jobId: string; lots: number; stats: MediaStats; status: JobStatus }> {
    const { prisma, adapter, tuning } = this.deps;
    if (!this.deps.storage) throw new Error("Object storage is not configured");
    const open = await prisma.historicalImportIssue.findMany({ where: { batchId, resolvedAt: null, kind: "IMAGE" }, select: { id: true, sourceRef: true } });
    const lotRefs = [...new Set(open.map((i) => i.sourceRef.split("#")[0]!))];
    const job = await JobTracker.start(prisma, { batchId, command: "retry-images", provider: adapter.provider, houseCodes: [...new Set(lotRefs.map((r) => r.split("/")[0]!))], dryRun: false });
    const media = new HistoricalMediaImporter(prisma, this.deps.storage, this.deps.fetchImage, new Semaphore(tuning.imageConcurrency), batchId);
    const stats: MediaStats = { imported: 0, reused: 0, failed: 0, bytesStored: 0 };
    const issues: ImportIssue[] = [];
    await prisma.historicalImportIssue.updateMany({ where: { id: { in: open.map((i) => i.id) } }, data: { resolvedAt: this.now(), attempts: { increment: 1 } } });
    await forEachLimit(lotRefs, tuning.imageConcurrency, async (ref) => {
      const [houseCode, auctionKey, lotKey] = ref.split("/");
      const lot = await prisma.lot.findUnique({
        where: { sourceProvider_sourceHouseId_sourceAuctionId_sourceLotId: { sourceProvider: adapter.provider, sourceHouseId: houseCode!, sourceAuctionId: auctionKey!, sourceLotId: lotKey! } },
        select: { id: true, houseId: true, title: true, sourceContent: true, house: { select: { rightsStatus: true } } },
      });
      const target = this.deps.targets.houses.find((h) => h.code === houseCode);
      if (!lot || !target || !rightsDecision(target).persistImages) return;
      const urls = ((lot.sourceContent as { images?: string[] } | null)?.images ?? []).filter((u) => typeof u === "string");
      await media.syncLot(lot.houseId, { id: lot.id, ref, altText: lot.title }, urls.map((url, position) => ({ url, position })), stats, issues);
    }, () => this.stopping);
    await job.issues(issues);
    job.add("imagesImported", stats.imported);
    job.add("imagesFailed", stats.failed);
    job.add("duplicatesPrevented", stats.reused);
    job.add("bytesStored", stats.bytesStored);
    const status: JobStatus = this.stopping ? "INTERRUPTED" : stats.failed ? "COMPLETED_WITH_ERRORS" : "COMPLETED";
    await job.finish(status);
    return { jobId: job.id, lots: lotRefs.length, stats, status };
  }

  /** Display name helper for reports. */
  static houseName(listingName: LangText, fallback: string): string {
    return pick(listingName) ?? fallback;
  }
}
