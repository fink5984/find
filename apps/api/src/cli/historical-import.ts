/**
 * `pnpm import:historical <command> [options]` — Phase 02.5 historical auction import.
 * See docs/HISTORICAL_IMPORT.md. Every writing command requires `--target <env>` matching
 * IMPORT_TARGET (default "development") so a run can never hit the wrong database by accident.
 */
import { parseArgs } from "node:util";
import { createPrismaClient, databaseNameFromUrl } from "@find/db";
import { loadConfig } from "../config/app-config.js";
import { createStorage } from "../modules/media/storage.js";
import { BidspiritFeedAdapter } from "../modules/historical-import/bidspirit-feed.adapter.js";
import { DEFAULT_TUNING, loadTargets, type ImportTuning } from "../modules/historical-import/config.js";
import { buildReport, demoCleanup, demoCleanupPreview, readManifest, rollbackBatch, verifyAgainstManifest } from "../modules/historical-import/maintenance.js";
import { HistoricalImportRunner, type Log } from "../modules/historical-import/runner.js";
import { HostPacer, safeGet, withRetry } from "../modules/historical-import/safe-http.js";

const HELP = `Usage: pnpm import:historical <command> [options]

Read-only (no content written; tracking rows only):
  discover        [--house all|<code>…]            build the discovery manifest (.local/historical-import/manifest.json)
  dry-run         [--house …] [--auction <key>]    validate + normalize everything, write a dry-run report
  verify          [--house …]                      compare the database with the manifest
  report                                           measured per-house import report
  status                                           recent import jobs
  cleanup-preview                                  what the demo-data cleanup would remove

Writing (require --target <env> = IMPORT_TARGET, default "development"):
  import          --house <code>|all [--auction <key>]
  resume          --batch <id>                     continue an interrupted batch from its checkpoint
  retry-failed    --batch <id>                     re-import auctions with failed records
  retry-images    --batch <id>                     re-download failed images
  rollback        --batch <id> [--yes]             preview, then (with --yes) remove a batch
  cleanup         [--yes] [--include-user-content] remove the fictional demo marketplace

Tuning: --concurrency <n> --image-concurrency <n> --batch-size <n> --request-interval <ms> --out <dir>`;

const WRITING = new Set(["import", "resume", "retry-failed", "retry-images", "rollback", "cleanup"]);

function out(line: string): void {
  process.stdout.write(`${line}\n`);
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      house: { type: "string", multiple: true },
      auction: { type: "string" },
      batch: { type: "string" },
      target: { type: "string" },
      yes: { type: "boolean", default: false },
      "include-user-content": { type: "boolean", default: false },
      concurrency: { type: "string" },
      "image-concurrency": { type: "string" },
      "batch-size": { type: "string" },
      "request-interval": { type: "string" },
      out: { type: "string" },
      help: { type: "boolean", default: false },
    },
  });
  const command = positionals[0];
  if (!command || values.help) {
    out(HELP);
    return;
  }

  const config = loadConfig({ ...process.env, JOBS_ENABLED: "false" });
  const expectedTarget = process.env.IMPORT_TARGET ?? "development";
  if (WRITING.has(command) && values.target !== expectedTarget) {
    throw new Error(`"${command}" writes data: pass --target ${expectedTarget} (IMPORT_TARGET) to confirm the intended environment`);
  }
  const int = (v: string | undefined, d: number, min = 1, max = 64) => (v === undefined ? d : Math.min(max, Math.max(min, Number.parseInt(v, 10) || d)));
  const tuning: ImportTuning = {
    ...DEFAULT_TUNING,
    catalogConcurrency: int(values.concurrency, DEFAULT_TUNING.catalogConcurrency, 1, 8),
    imageConcurrency: int(values["image-concurrency"], DEFAULT_TUNING.imageConcurrency, 1, 32),
    lotBatchSize: int(values["batch-size"], DEFAULT_TUNING.lotBatchSize, 10, 500),
    minRequestIntervalMs: int(values["request-interval"], DEFAULT_TUNING.minRequestIntervalMs, 0, 10_000),
  };
  const outDir = values.out ?? process.env.HISTORICAL_IMPORT_DIR ?? "../../.local/historical-import";
  const log: Log = (level, msg, data) => process.stderr.write(`${JSON.stringify({ time: new Date().toISOString(), level, msg, ...data })}\n`);

  const dbHost = (() => {
    try {
      return new URL(config.databaseUrl).hostname;
    } catch {
      return "?";
    }
  })();
  out(`[historical-import] ${command} · database "${databaseNameFromUrl(config.databaseUrl)}" @ ${dbHost} · storage ${config.storage.driver} · env ${expectedTarget}`);

  const prisma = createPrismaClient({ connectionString: config.databaseUrl });
  const storage = createStorage(config);
  const adapter = new BidspiritFeedAdapter(tuning, log);
  const imagePacer = new HostPacer(tuning.minRequestIntervalMs);
  const fetchImage = async (url: string) =>
    (
      await withRetry(
        async () => {
          await imagePacer.wait(new URL(url).hostname);
          return safeGet(url, { allowedHosts: adapter.imageHosts, maxBytes: tuning.maxImageBytes, timeoutMs: tuning.requestTimeoutMs, headers: { accept: "image/*" } });
        },
        { maxAttempts: tuning.maxAttempts, onRetry: (attempt, e, delayMs) => log("warn", "image_retry", { url, attempt, code: e.code, delayMs }) },
      )
    ).body;
  const runner = new HistoricalImportRunner({ prisma, storage, adapter, targets: loadTargets(), tuning, outDir, log, fetchImage });

  let signals = 0;
  const onSignal = () => {
    signals++;
    if (signals > 1) process.exit(130);
    out("[historical-import] stopping after the current batch (Ctrl+C again to abort immediately)…");
    runner.stop();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  const houses = values.house?.length ? values.house.flatMap((h) => h.split(",")) : ["all"];
  const requireBatch = () => {
    if (!values.batch || !/^[0-9a-f-]{36}$/.test(values.batch)) throw new Error("--batch <uuid> is required");
    return values.batch;
  };
  const show = (label: string, value: unknown) => out(`${label}\n${JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)}`);

  try {
    switch (command) {
      case "discover": {
        const { manifest, file } = await runner.discover(houses);
        for (const h of manifest.houses) {
          const by = (s: string) => h.auctions.filter((a) => a.discoveryStatus === s).length;
          const done = h.auctions.filter((a) => a.discoveryStatus === "DISCOVERED");
          out(`  ${h.code}: ${h.catalogsListed} catalogues · ${by("DISCOVERED")} completed · ${by("EXCLUDED_NOT_COMPLETED")} not completed · ${by("EXCLUDED_NOT_AUCTION")} not auctions · ${by("FETCH_FAILED")} failed · lots ${done.reduce((n, a) => n + (a.lotsInDocument ?? 0), 0)} · images ${done.reduce((n, a) => n + (a.imageCount ?? 0), 0)} · ${done[0]?.date ?? "-"} → ${done.at(-1)?.date ?? "-"} · rights ${h.rights.status}`);
        }
        out(`manifest: ${file}`);
        break;
      }
      case "dry-run": {
        const { report, file } = await runner.dryRun(houses, { auctionKey: values.auction });
        show("dry-run summary:", report.houses);
        out(`report: ${file}`);
        break;
      }
      case "import": {
        if (!values.house?.length) throw new Error("--house <code>|all is required for import");
        const r = await runner.import(houses, { auctionKey: values.auction });
        show(`import ${r.status} · batch ${r.batchId}`, { counters: r.counters, issues: r.issues, rightsBlockers: r.blockers });
        break;
      }
      case "resume": {
        const batch = requireBatch();
        const job = await prisma.historicalImportJob.findFirst({ where: { batchId: batch }, orderBy: { startedAt: "asc" }, select: { houseCodes: true } });
        if (!job) throw new Error(`No import batch ${batch}`);
        const r = await runner.import(job.houseCodes, { batchId: batch });
        show(`resume ${r.status} · batch ${r.batchId}`, { counters: r.counters, issues: r.issues, rightsBlockers: r.blockers });
        break;
      }
      case "retry-failed": {
        const r = await runner.retryFailed(requireBatch());
        if (!r) out("nothing to retry");
        else show(`retry-failed ${r.status}`, { counters: r.counters, issues: r.issues });
        break;
      }
      case "retry-images": {
        const r = await runner.retryImages(requireBatch());
        show(`retry-images ${r.status}`, r);
        break;
      }
      case "verify": {
        const manifest = await readManifest(outDir);
        if (!manifest) throw new Error(`No manifest in ${outDir}; run "discover" first`);
        const v = await verifyAgainstManifest(prisma, manifest, adapter.provider, houses[0] === "all" ? null : houses);
        for (const h of v.houses) out(`  ${h.house}: auctions ${h.auctionsComplete}/${h.auctionsDiscovered} complete (${h.auctionsMissing.length} missing) · lots ${h.lotsImported}/${h.lotsExpected} · results ${h.resultsImported} · images ${h.imagesImported}/${h.imagesExpected} · ${h.complete ? "COMPLETE" : "NOT COMPLETE"}`);
        break;
      }
      case "report":
        show("report:", await buildReport(prisma, await readManifest(outDir)));
        break;
      case "status": {
        const jobs = await prisma.historicalImportJob.findMany({ orderBy: { startedAt: "desc" }, take: 15 });
        for (const j of jobs) out(`  ${j.startedAt.toISOString()} ${j.command.padEnd(12)} ${j.status.padEnd(21)} batch ${j.batchId} houses ${j.houseCodes.join(",")} auctions ${j.auctionsImported}/${j.auctionsDiscovered} lots ${j.lotsImported}/${j.lotsDiscovered} images ${j.imagesImported} (+${j.imagesFailed} failed)`);
        break;
      }
      case "cleanup-preview":
        show("demo cleanup preview:", await demoCleanupPreview(prisma));
        break;
      case "cleanup":
        show("demo cleanup:", await demoCleanup(prisma, storage, { confirm: values.yes, nodeEnv: config.nodeEnv, outDir, includeUserContent: values["include-user-content"] }));
        break;
      case "rollback":
        show("rollback:", await rollbackBatch(prisma, storage, requireBatch(), values.yes, outDir));
        break;
      default:
        out(HELP);
        process.exitCode = 2;
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`[historical-import] failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
