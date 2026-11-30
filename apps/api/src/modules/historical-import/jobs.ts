/** Persistent tracking of import runs (historical_import_job / historical_import_issue). */
import type { PrismaClient } from "@find/db";
import type { ImportIssue } from "./types.js";

export type JobStatus = "RUNNING" | "COMPLETED" | "COMPLETED_WITH_ERRORS" | "FAILED" | "INTERRUPTED" | "BLOCKED";

export interface JobCounters {
  auctionsDiscovered: number;
  auctionsImported: number;
  lotsDiscovered: number;
  lotsImported: number;
  resultsImported: number;
  imagesImported: number;
  imagesFailed: number;
  recordsSkipped: number;
  duplicatesPrevented: number;
  bytesStored: number;
}

export const emptyCounters = (): JobCounters => ({
  auctionsDiscovered: 0,
  auctionsImported: 0,
  lotsDiscovered: 0,
  lotsImported: 0,
  resultsImported: 0,
  imagesImported: 0,
  imagesFailed: 0,
  recordsSkipped: 0,
  duplicatesPrevented: 0,
  bytesStored: 0,
});

export class JobTracker {
  readonly counters = emptyCounters();
  private readonly completed = new Set<string>();
  private readonly blockers: string[] = [];
  issueCount = 0;

  private constructor(
    private readonly prisma: PrismaClient,
    readonly id: string,
    readonly batchId: string,
  ) {}

  static async start(prisma: PrismaClient, input: { batchId: string; command: string; provider: string; houseCodes: string[]; dryRun: boolean }): Promise<JobTracker> {
    const { provider, ...rest } = input;
    const row = await prisma.historicalImportJob.create({ data: { ...rest, sourceProvider: provider, status: "RUNNING" }, select: { id: true } });
    return new JobTracker(prisma, row.id, input.batchId);
  }

  /** Auctions completed by earlier runs of the same batch (resume). */
  static async completedInBatch(prisma: PrismaClient, batchId: string): Promise<Set<string>> {
    const rows = await prisma.historicalImportJob.findMany({ where: { batchId }, select: { checkpoint: true } });
    const done = new Set<string>();
    for (const r of rows) for (const k of ((r.checkpoint as { completedAuctions?: string[] } | null)?.completedAuctions ?? [])) done.add(k);
    return done;
  }

  add(counter: keyof JobCounters, n = 1): void {
    this.counters[counter] += n;
  }

  blocker(text: string): void {
    if (!this.blockers.includes(text)) this.blockers.push(text);
  }

  get rightsBlockers(): readonly string[] {
    return this.blockers;
  }

  async issues(list: ImportIssue[]): Promise<void> {
    if (!list.length) return;
    this.issueCount += list.length;
    for (let i = 0; i < list.length; i += 500) {
      await this.prisma.historicalImportIssue.createMany({
        data: list.slice(i, i + 500).map((x) => ({ jobId: this.id, batchId: this.batchId, kind: x.kind, sourceRef: x.sourceRef.slice(0, 300), code: x.code.slice(0, 60), message: x.message.slice(0, 1000) })),
      });
    }
  }

  /** Records a finished auction and flushes counters (the resume point). */
  async checkpoint(auctionRef?: string): Promise<void> {
    if (auctionRef) this.completed.add(auctionRef);
    await this.prisma.historicalImportJob.update({
      where: { id: this.id },
      data: { ...this.counterData(), checkpoint: { completedAuctions: [...this.completed] }, rightsBlockers: this.blockers.length ? this.blockers : undefined },
    });
  }

  async finish(status: JobStatus, error?: string): Promise<void> {
    await this.prisma.historicalImportJob.update({
      where: { id: this.id },
      data: { ...this.counterData(), status, finishedAt: new Date(), error: error?.slice(0, 2000) ?? null, checkpoint: { completedAuctions: [...this.completed] }, rightsBlockers: this.blockers.length ? this.blockers : undefined },
    });
  }

  private counterData() {
    const { bytesStored, ...ints } = this.counters;
    return { ...ints, bytesStored: BigInt(bytesStored) };
  }
}
