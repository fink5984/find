/**
 * Transactional outbox dispatcher (at-least-once).
 *
 *  1. claim  — in a short transaction: lock due PENDING rows with FOR UPDATE SKIP LOCKED, keep per
 *              partition (lot or auction) only the contiguous run starting at the partition's
 *              lowest pending sequence (preserves per-lot order across concurrent workers), and
 *              write a lease (locked_by / locked_until); commit.
 *  2. publish — outside any transaction, in (partition, sequence) order.
 *  3. ack    — mark DELIVERED (only rows still leased by this worker), or on failure schedule a
 *              retry with exponential backoff; after MAX_ATTEMPTS the row becomes FAILED and is
 *              reported (it then no longer blocks its partition).
 *
 * A crash between 1 and 3 leaves leased rows; when the lease expires another worker claims and
 * publishes them again → duplicates are possible, losses are not. Consumers deduplicate by
 * (scope, sequence). Rolled-back commands never wrote outbox rows, so they are never published.
 */
import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { JsonLogger } from "../../../common/logger.js";
import { APP_CONFIG, type AppConfig } from "../../../config/app-config.js";
import { PrismaService } from "../../../database/prisma.service.js";
import { EngineMetrics } from "../application/metrics.js";
import { OutboxSignal } from "../application/outbox-signal.js";
import { uuidv7 } from "../infrastructure/ids.js";

export const EVENTS_CHANNEL = "find_auction_events";
const MAX_ATTEMPTS = 10;
const LEASE_SECONDS = 30;

export interface ClaimedMessage {
  id: string;
  eventId: string;
  partitionKey: string;
  sequence: bigint;
  createdAt: Date;
  attempts: number;
}

/** Where committed events go. The default publisher is PostgreSQL NOTIFY (cross-instance). */
export interface OutboxPublisher {
  publish(messages: ClaimedMessage[]): Promise<void>;
}

@Injectable()
export class PgNotifyPublisher implements OutboxPublisher {
  constructor(private readonly prisma: PrismaService) {}

  /** One statement; NOTIFY payloads are event ids only (never event contents). */
  async publish(messages: ClaimedMessage[]): Promise<void> {
    if (!messages.length) return;
    const ids = messages.map((m) => m.eventId);
    // $executeRaw: pg_notify returns void, which a row-returning query cannot deserialize.
    await this.prisma.client.$executeRaw`SELECT pg_notify(${EVENTS_CHANNEL}, x.id) FROM unnest(${ids}::text[]) WITH ORDINALITY AS x(id, ord) ORDER BY x.ord`;
  }
}

@Injectable()
export class OutboxDispatcher implements OnApplicationBootstrap, OnModuleDestroy {
  readonly workerId = `w-${uuidv7().slice(-12)}`;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private again = false;
  private stopped = false;
  /** Test hook: replaces the publisher (e.g. to simulate delivery failures). */
  publisher: OutboxPublisher;

  constructor(
    private readonly prisma: PrismaService,
    private readonly metrics: EngineMetrics,
    private readonly logger: JsonLogger,
    signal: OutboxSignal,
    pg: PgNotifyPublisher,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    this.publisher = pg;
    signal.onKick(() => this.trigger());
  }

  onApplicationBootstrap(): void {
    if (!this.config.engine.outboxEnabled) return;
    this.timer = setInterval(() => this.trigger(), this.config.engine.outboxIntervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
  }

  /** Coalesces wake-ups: at most one dispatch loop runs per process. */
  trigger(): void {
    if (!this.config.engine.outboxEnabled || this.stopped) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    void (async () => {
      try {
        do {
          this.again = false;
          while ((await this.dispatchOnce()) > 0 && !this.stopped) {
            /* drain */
          }
        } while (this.again && !this.stopped);
      } catch (error) {
        this.logger.event("error", "outbox_dispatch_failed", { error: error instanceof Error ? error.name : "unknown" });
      } finally {
        this.running = false;
      }
    })();
  }

  /** Claims, publishes and acknowledges one batch. Returns the number of messages handled. */
  async dispatchOnce(batchSize = 500): Promise<number> {
    const batch = await this.claim(batchSize);
    if (!batch.length) return 0;
    try {
      await this.publisher.publish(batch);
      await this.ack(batch);
    } catch (error) {
      await this.fail(batch, error instanceof Error ? error.name : "publish_failed");
    }
    return batch.length;
  }

  async claim(batchSize = 500, workerId = this.workerId): Promise<ClaimedMessage[]> {
    return this.prisma.client.$transaction(async (tx) => {
      const candidates = await tx.$queryRaw<{ id: string; event_id: string; partition_key: string; sequence: bigint; created_at: Date; attempts: number }[]>`
        SELECT id, event_id, partition_key, sequence, created_at, attempts FROM outbox_message
         WHERE status = 'PENDING' AND next_attempt_at <= now() AND (locked_until IS NULL OR locked_until < now())
         ORDER BY created_at, partition_key, sequence
         LIMIT ${batchSize}
         FOR UPDATE SKIP LOCKED`;
      if (!candidates.length) return [];
      const keys = [...new Set(candidates.map((c) => c.partition_key))];
      const heads = await tx.$queryRaw<{ partition_key: string; min_seq: bigint }[]>`
        SELECT partition_key, min(sequence) AS min_seq FROM outbox_message
         WHERE status = 'PENDING' AND partition_key = ANY(${keys}::text[]) GROUP BY partition_key`;
      const headBy = new Map(heads.map((h) => [h.partition_key, h.min_seq]));
      const keep: typeof candidates = [];
      const byPartition = new Map<string, typeof candidates>();
      for (const c of candidates) byPartition.set(c.partition_key, [...(byPartition.get(c.partition_key) ?? []), c]);
      for (const [key, rows] of byPartition) {
        rows.sort((a, b) => (a.sequence < b.sequence ? -1 : 1));
        let expected = headBy.get(key);
        for (const r of rows) {
          if (r.sequence !== expected) break; // an earlier message is leased elsewhere or not yet due
          keep.push(r);
          expected = r.sequence + 1n;
        }
      }
      if (!keep.length) return [];
      await tx.$executeRaw`UPDATE outbox_message SET locked_by = ${workerId}, locked_until = now() + make_interval(secs => ${LEASE_SECONDS}) WHERE id = ANY(${keep.map((k) => k.id)}::uuid[])`;
      return keep
        .sort((a, b) => (a.partition_key === b.partition_key ? (a.sequence < b.sequence ? -1 : 1) : a.partition_key < b.partition_key ? -1 : 1))
        .map((k) => ({ id: k.id, eventId: k.event_id, partitionKey: k.partition_key, sequence: k.sequence, createdAt: k.created_at, attempts: k.attempts }));
    });
  }

  async ack(batch: ClaimedMessage[], workerId = this.workerId): Promise<void> {
    const n = await this.prisma.client.$executeRaw`
      UPDATE outbox_message SET status = 'DELIVERED', delivered_at = now(), attempts = attempts + 1, locked_by = NULL, locked_until = NULL, last_error = NULL
       WHERE id = ANY(${batch.map((b) => b.id)}::uuid[]) AND locked_by = ${workerId}`;
    this.metrics.outboxDelivered += n;
    const now = Date.now();
    for (const b of batch) this.metrics.outboxLagMs.add(now - b.createdAt.getTime());
  }

  async fail(batch: ClaimedMessage[], error: string, workerId = this.workerId): Promise<void> {
    this.metrics.outboxFailedAttempts += batch.length;
    await this.prisma.client.$executeRaw`
      UPDATE outbox_message SET attempts = attempts + 1, last_error = ${error.slice(0, 500)},
             status = CASE WHEN attempts + 1 >= ${MAX_ATTEMPTS} THEN 'FAILED'::outbox_status ELSE 'PENDING'::outbox_status END,
             next_attempt_at = now() + make_interval(secs => LEAST(power(2, attempts + 1), 300)::int),
             locked_by = NULL, locked_until = NULL
       WHERE id = ANY(${batch.map((b) => b.id)}::uuid[]) AND locked_by = ${workerId}`;
    this.logger.event("warn", "outbox_delivery_failed", { messages: batch.length, error });
  }

  /** Backlog for health checks and the admin metrics endpoint. */
  async health(): Promise<{ pending: number; failed: number; oldestPendingAgeMs: number | null; leased: number }> {
    const r = await this.prisma.client.$queryRaw<{ pending: bigint; failed: bigint; leased: bigint; oldest: Date | null }[]>`
      SELECT count(*) FILTER (WHERE status = 'PENDING') AS pending,
             count(*) FILTER (WHERE status = 'FAILED') AS failed,
             count(*) FILTER (WHERE status = 'PENDING' AND locked_until > now()) AS leased,
             min(created_at) FILTER (WHERE status = 'PENDING') AS oldest
        FROM outbox_message`;
    const row = r[0]!;
    return { pending: Number(row.pending), failed: Number(row.failed), leased: Number(row.leased), oldestPendingAgeMs: row.oldest ? Date.now() - row.oldest.getTime() : null };
  }
}
