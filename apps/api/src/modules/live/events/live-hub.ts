/**
 * Fan-out of committed live-session events (notification transport only, never authoritative).
 * Mirrors the engine's RealtimeHub: LISTEN on PostgreSQL, load committed rows by id, push to the
 * subscribers of this instance. Cross-instance distribution comes from PostgreSQL itself.
 */
import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { PgClient } from "@find/db";
import { Subject } from "rxjs";
import { JsonLogger } from "../../../common/logger.js";
import { APP_CONFIG, type AppConfig } from "../../../config/app-config.js";
import { PrismaService } from "../../../database/prisma.service.js";
import { LIVE_CHANNEL } from "../infrastructure/live.repository.js";

export interface LiveHubEvent {
  id: string;
  sessionId: string;
  houseId: string;
  auctionId: string;
  sequence: bigint;
  type: string;
  visibility: "PUBLIC" | "STAFF";
  occurredAt: Date;
  payload: Record<string, unknown>;
}

@Injectable()
export class LiveHub implements OnApplicationBootstrap, OnModuleDestroy {
  readonly events$ = new Subject<LiveHubEvent>();
  private client: PgClient | null = null;
  private stopped = false;
  private pending = new Set<string>();
  private flushTimer: NodeJS.Timeout | null = null;
  private seen = new Set<string>();
  connected = false;
  /** Open server-sent-event streams on this instance, per session (measured, not estimated). */
  private readonly subscribers = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: JsonLogger,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (this.config.engine.realtimeEnabled) await this.connect();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    const c = this.client;
    this.client = null;
    await c?.end().catch(() => undefined);
    this.events$.complete();
  }

  subscribed(sessionId: string, delta: 1 | -1): void {
    const n = (this.subscribers.get(sessionId) ?? 0) + delta;
    if (n <= 0) this.subscribers.delete(sessionId);
    else this.subscribers.set(sessionId, n);
  }

  subscriberCount(sessionId: string): number {
    return this.subscribers.get(sessionId) ?? 0;
  }

  private async connect(attempt = 0): Promise<void> {
    if (this.stopped) return;
    const client = new PgClient({ connectionString: this.config.databaseUrl, options: "-c TimeZone=UTC" });
    client.on("notification", (msg) => {
      if (msg.channel === LIVE_CHANNEL && msg.payload) this.enqueue(msg.payload);
    });
    client.on("error", () => {
      this.connected = false;
      this.logger.event("warn", "live_listener_error", {});
      void client.end().catch(() => undefined);
      if (this.client === client) this.client = null;
      if (!this.stopped) setTimeout(() => void this.connect(1), 1000).unref();
    });
    try {
      await client.connect();
      await client.query(`LISTEN ${LIVE_CHANNEL}`);
      this.client = client;
      this.connected = true;
    } catch {
      this.connected = false;
      await client.end().catch(() => undefined);
      const delay = Math.min(30_000, 500 * 2 ** attempt);
      this.logger.event("warn", "live_listener_connect_failed", { retryInMs: delay });
      if (!this.stopped) setTimeout(() => void this.connect(attempt + 1), delay).unref();
    }
  }

  enqueue(eventId: string): void {
    if (!/^[0-9a-f-]{36}$/.test(eventId)) return;
    this.pending.add(eventId);
    if (!this.flushTimer) this.flushTimer = setTimeout(() => void this.flush(), 5);
  }

  private async flush(): Promise<void> {
    this.flushTimer = null;
    const ids = [...this.pending];
    this.pending.clear();
    if (!ids.length || this.stopped) return;
    try {
      const rows = await this.prisma.client.$queryRaw<{ id: string; session_id: string; house_id: string; auction_id: string; sequence: bigint; event_type: string; visibility: "PUBLIC" | "STAFF"; occurred_at: Date; payload: Record<string, unknown> }[]>`
        SELECT e.id, e.session_id, e.house_id, s.auction_id, e.sequence, e.event_type, e.visibility, e.occurred_at, e.payload
          FROM live_session_event e JOIN live_session s ON s.id = e.session_id
         WHERE e.id = ANY(${ids}::uuid[])
         ORDER BY e.session_id, e.sequence`;
      for (const r of rows) {
        if (this.seen.has(r.id)) continue;
        this.seen.add(r.id);
        if (this.seen.size > 50_000) this.seen = new Set([...this.seen].slice(-25_000));
        this.events$.next({ id: r.id, sessionId: r.session_id, houseId: r.house_id, auctionId: r.auction_id, sequence: r.sequence, type: r.event_type, visibility: r.visibility, occurredAt: r.occurred_at, payload: r.payload });
      }
    } catch (error) {
      this.logger.event("warn", "live_fetch_failed", { error: error instanceof Error ? error.name : "unknown" });
    }
  }
}
