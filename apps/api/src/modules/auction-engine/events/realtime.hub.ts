/**
 * Realtime fan-out (notification transport only — never the source of truth).
 *
 * Every API instance LISTENs on the PostgreSQL channel the outbox publishes to, loads the
 * committed events by id and pushes them to its own subscribers (server-sent event streams).
 * This gives cross-instance distribution without Redis; Redis pub/sub can replace the transport
 * later without touching the engine. Clients detect gaps by sequence and recover from the
 * snapshot/events endpoints, so a missed notification only costs latency, never correctness.
 */
import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { PgClient } from "@find/db";
import { Subject } from "rxjs";
import { JsonLogger } from "../../../common/logger.js";
import { APP_CONFIG, type AppConfig } from "../../../config/app-config.js";
import { PrismaService } from "../../../database/prisma.service.js";
import { EVENTS_CHANNEL } from "./outbox.dispatcher.js";

export interface HubEvent {
  id: string;
  houseId: string;
  auctionId: string;
  houseSlug: string;
  auctionSlug: string;
  lotId: string | null;
  lotNumber: string | null;
  type: string;
  sequence: bigint;
  publicSequence: bigint | null;
  stateVersion: bigint;
  visibility: "PUBLIC" | "PRIVATE";
  occurredAt: Date;
  publicPayload: Record<string, unknown> | null;
  privatePayload: Record<string, unknown>;
  subjectBidderId: string | null;
}

/** Bidders whose private status may have changed with this event (ids never leave the server). */
export function affectedBidders(e: HubEvent): string[] {
  const p = e.privatePayload;
  const ids = [e.subjectBidderId, p.bidderId, p.leaderBidderId, p.previousLeaderBidderId, p.winnerBidderId].filter((x): x is string => typeof x === "string");
  return [...new Set(ids)];
}

@Injectable()
export class RealtimeHub implements OnApplicationBootstrap, OnModuleDestroy {
  readonly events$ = new Subject<HubEvent>();
  private client: PgClient | null = null;
  private stopped = false;
  private pending = new Set<string>();
  private flushTimer: NodeJS.Timeout | null = null;
  private seen = new Set<string>();
  connected = false;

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

  private async connect(attempt = 0): Promise<void> {
    if (this.stopped) return;
    const client = new PgClient({ connectionString: this.config.databaseUrl, options: "-c TimeZone=UTC" });
    client.on("notification", (msg) => {
      if (msg.channel === EVENTS_CHANNEL && msg.payload) this.enqueue(msg.payload);
    });
    client.on("error", () => {
      this.connected = false;
      this.logger.event("warn", "realtime_listener_error", {});
      void client.end().catch(() => undefined);
      if (this.client === client) this.client = null;
      if (!this.stopped) setTimeout(() => void this.connect(1), 1000).unref();
    });
    try {
      await client.connect();
      await client.query(`LISTEN ${EVENTS_CHANNEL}`);
      this.client = client;
      this.connected = true;
    } catch {
      this.connected = false;
      await client.end().catch(() => undefined);
      const delay = Math.min(30_000, 500 * 2 ** attempt);
      this.logger.event("warn", "realtime_listener_connect_failed", { retryInMs: delay });
      if (!this.stopped) setTimeout(() => void this.connect(attempt + 1), delay).unref();
    }
  }

  /** Batches notifications for a few milliseconds and loads the events in one query. */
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
      const rows = await this.prisma.client.$queryRaw<
        { id: string; house_id: string; auction_id: string; house_slug: string; auction_slug: string; lot_id: string | null; lot_number: string | null; event_type: string; sequence: bigint; public_sequence: bigint | null; state_version: bigint; visibility: "PUBLIC" | "PRIVATE"; occurred_at: Date; public_payload: Record<string, unknown> | null; private_payload: Record<string, unknown>; subject_bidder_id: string | null }[]
      >`SELECT e.id, e.house_id, e.auction_id, h.slug AS house_slug, a.slug AS auction_slug, e.lot_id, l.lot_number, e.event_type, e.sequence, e.public_sequence,
               e.state_version, e.visibility::text AS visibility, e.occurred_at, e.public_payload, e.private_payload, e.subject_bidder_id
          FROM auction_event e JOIN auction a ON a.id = e.auction_id JOIN auction_house h ON h.id = e.house_id LEFT JOIN lot l ON l.id = e.lot_id
         WHERE e.id = ANY(${ids}::uuid[])
         ORDER BY e.auction_id, e.lot_id NULLS FIRST, e.sequence`;
      for (const r of rows) {
        // Duplicate deliveries (at-least-once outbox) are dropped here; clients dedupe again.
        if (this.seen.has(r.id)) continue;
        this.seen.add(r.id);
        if (this.seen.size > 50_000) this.seen = new Set([...this.seen].slice(-25_000));
        this.events$.next({
          id: r.id,
          houseId: r.house_id,
          auctionId: r.auction_id,
          houseSlug: r.house_slug,
          auctionSlug: r.auction_slug,
          lotId: r.lot_id,
          lotNumber: r.lot_number,
          type: r.event_type,
          sequence: r.sequence,
          publicSequence: r.public_sequence,
          stateVersion: r.state_version,
          visibility: r.visibility,
          occurredAt: r.occurred_at,
          publicPayload: r.public_payload,
          privatePayload: r.private_payload,
          subjectBidderId: r.subject_bidder_id,
        });
      }
    } catch (error) {
      this.logger.event("warn", "realtime_fetch_failed", { error: error instanceof Error ? error.name : "unknown" });
    }
  }
}
