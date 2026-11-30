import { Injectable } from "@nestjs/common";

/** Bounded reservoir for latency percentiles (last N samples). */
class Reservoir {
  private readonly values: number[] = [];
  constructor(private readonly size = 5000) {}
  add(v: number): void {
    this.values.push(v);
    if (this.values.length > this.size) this.values.shift();
  }
  percentile(p: number): number | null {
    if (!this.values.length) return null;
    const sorted = [...this.values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
  }
  get count(): number {
    return this.values.length;
  }
}

/**
 * In-process engine metrics (per API instance). Exposed to platform admins at
 * GET /api/v1/admin/engine/health and logged by the simulator/benchmarks. A production deployment
 * would export these to the monitoring system (package 08); names are stable for that purpose.
 */
@Injectable()
export class EngineMetrics {
  readonly startedAt = new Date();
  commandsReceived = new Map<string, number>();
  accepted = 0;
  rejected = new Map<string, number>();
  failures = new Map<string, number>();
  replays = 0;
  idempotencyConflicts = 0;
  retries = 0;
  staleConflicts = 0;
  gateRejections = 0;
  recoveryRequests = 0;
  outboxDelivered = 0;
  outboxFailedAttempts = 0;
  readonly commandLatencyMs = new Reservoir();
  readonly transactionMs = new Reservoir();
  readonly lockWaitMs = new Reservoir();
  readonly outboxLagMs = new Reservoir();

  private inc(map: Map<string, number>, key: string): void {
    map.set(key, (map.get(key) ?? 0) + 1);
  }

  received(type: string): void {
    this.inc(this.commandsReceived, type);
  }
  rejection(code: string): void {
    this.inc(this.rejected, code);
    if (code === "STALE_STATE") this.staleConflicts++;
  }
  failure(label: string): void {
    this.inc(this.failures, label);
  }

  snapshot() {
    const pct = (r: Reservoir) => ({ samples: r.count, p50: r.percentile(50), p95: r.percentile(95), p99: r.percentile(99) });
    return {
      since: this.startedAt.toISOString(),
      commandsReceived: Object.fromEntries(this.commandsReceived),
      accepted: this.accepted,
      rejected: Object.fromEntries(this.rejected),
      failures: Object.fromEntries(this.failures),
      replays: this.replays,
      idempotencyConflicts: this.idempotencyConflicts,
      retries: this.retries,
      staleConflicts: this.staleConflicts,
      gateRejections: this.gateRejections,
      recoveryRequests: this.recoveryRequests,
      outboxDelivered: this.outboxDelivered,
      outboxFailedAttempts: this.outboxFailedAttempts,
      commandLatencyMs: pct(this.commandLatencyMs),
      transactionMs: pct(this.transactionMs),
      lockWaitMs: pct(this.lockWaitMs),
      outboxLagMs: pct(this.outboxLagMs),
    };
  }
}
