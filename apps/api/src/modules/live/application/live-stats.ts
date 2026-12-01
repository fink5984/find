/**
 * Platform-level live statistics (measured from PostgreSQL; never estimated). Used by the
 * Super Admin overview and system health.
 */
import { Inject, Injectable } from "@nestjs/common";
import type { AdminBroadcastRowDto, AdminBroadcastsDto } from "@find/contracts";
import { APP_CONFIG, type AppConfig } from "../../../config/app-config.js";
import { PrismaService } from "../../../database/prisma.service.js";
import { deriveStatus } from "../domain/live-domain.js";
import { LiveHub } from "../events/live-hub.js";
import { MEDIA_PROVIDER, type MediaProvider } from "../media/media-provider.js";

@Injectable()
export class LiveStats {
  constructor(
    private readonly prisma: PrismaService,
    private readonly hub: LiveHub,
    @Inject(MEDIA_PROVIDER) readonly media: MediaProvider,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Phase 04.6 broadcast administration: configuration state (never values), a real connection
   * test, active broadcasts and history with measured viewers/interruptions, and 30-day usage per
   * house from provider samples. Unmeasured values are null, never estimated.
   */
  async broadcastAdmin(testConnection: boolean): Promise<AdminBroadcastsDto> {
    const lk = this.config.live;
    const rows = await this.prisma.client.$queryRaw<
      { id: string; house_slug: string; house_name: string; auction_slug: string; auction_title: string; status: string; publisher_mode: "BROWSER" | "INGRESS"; started_at: Date | null; ended_at: Date | null; interruptions: bigint; viewers: number | null; viewers_at: Date | null }[]
    >`
      SELECT b.id, h.slug AS house_slug, h.name AS house_name, a.slug AS auction_slug, a.title AS auction_title, b.status::text AS status,
             b.publisher_mode::text AS publisher_mode, b.started_at, b.ended_at,
             (SELECT count(*) FROM live_session_event e WHERE e.session_id = b.session_id AND e.event_type = 'BroadcastStatusChanged'
                AND e.payload->>'status' IN ('RECONNECTING', 'OFFLINE') AND e.occurred_at >= b.created_at) AS interruptions,
             u.viewer_count AS viewers, u.sampled_at AS viewers_at
        FROM broadcast_session b
        JOIN live_session s ON s.id = b.session_id
        JOIN auction a ON a.id = s.auction_id
        JOIN auction_house h ON h.id = b.house_id
        LEFT JOIN LATERAL (SELECT viewer_count, sampled_at FROM broadcast_usage_sample x WHERE x.broadcast_id = b.id ORDER BY sampled_at DESC LIMIT 1) u ON true
       WHERE s.kind = 'PRODUCTION'
       ORDER BY b.created_at DESC
       LIMIT 100`;
    const now = Date.now();
    const map = (r: (typeof rows)[number]): AdminBroadcastRowDto => ({
      id: r.id,
      house: { slug: r.house_slug, name: r.house_name },
      auction: { slug: r.auction_slug, title: r.auction_title },
      status: r.status,
      publisherMode: r.publisher_mode,
      startedAt: r.started_at?.toISOString() ?? null,
      endedAt: r.ended_at?.toISOString() ?? null,
      durationSeconds: r.started_at ? Math.round(((r.ended_at?.getTime() ?? now) - r.started_at.getTime()) / 1000) : null,
      viewers: r.status !== "BROADCAST_ENDED" && r.viewers_at && now - r.viewers_at.getTime() < 60_000 ? r.viewers : null,
      interruptions: Number(r.interruptions),
    });
    const usage = await this.prisma.client.$queryRaw<{ slug: string; name: string; broadcast_seconds: bigint | null; viewer_seconds: bigint | null; peak: number | null; broadcasts: bigint }[]>`
      SELECT h.slug, h.name,
             sum(u.interval_seconds) FILTER (WHERE u.publisher_connected) AS broadcast_seconds,
             sum(u.interval_seconds::bigint * u.viewer_count) AS viewer_seconds,
             max(u.viewer_count) AS peak,
             count(DISTINCT u.broadcast_id) AS broadcasts
        FROM broadcast_usage_sample u JOIN auction_house h ON h.id = u.house_id
       WHERE u.sampled_at > now() - interval '30 days'
       GROUP BY h.slug, h.name ORDER BY viewer_seconds DESC NULLS LAST`;
    return {
      provider: this.media.name,
      configured: this.media.available,
      config: { url: !!lk.livekitUrl, publicUrl: !!lk.livekitPublicUrl, apiKey: !!lk.livekitApiKey, apiSecret: !!lk.livekitApiSecret, ingressEnabled: lk.ingressEnabled, recordingEnabled: lk.recordingEnabled, roomPrefix: lk.roomPrefix },
      connection: testConnection ? await this.testProvider() : null,
      active: rows.filter((r) => r.status !== "BROADCAST_ENDED").map(map),
      history: rows.filter((r) => r.status === "BROADCAST_ENDED").slice(0, 50).map(map),
      usage: usage.map((u) => ({ house: { slug: u.slug, name: u.name }, broadcastMinutes: Math.round(Number(u.broadcast_seconds ?? 0n) / 60), viewerMinutes: Math.round(Number(u.viewer_seconds ?? 0n) / 60), peakViewers: u.peak ?? 0, broadcasts: Number(u.broadcasts) })),
      usageWindowDays: 30,
    };
  }

  get listenerConnected(): boolean {
    return this.hub.connected;
  }

  async sessions(productionOnly: boolean): Promise<Record<"PREPARING" | "READY" | "LIVE" | "PAUSED" | "COMPLETED" | "CANCELLED", number>> {
    const rows = await this.prisma.client.$queryRaw<{ prep: "PREPARING" | "READY"; run_state: "UPCOMING" | "PRE_BIDDING" | "OPEN" | "PAUSED" | "CLOSED" | "CANCELLED"; n: bigint }[]>`
      SELECT s.prep_status::text AS prep, a.run_state::text AS run_state, count(*) AS n
        FROM live_session s JOIN auction a ON a.id = s.auction_id
       WHERE (${productionOnly}::boolean = false OR s.kind = 'PRODUCTION')
       GROUP BY 1, 2`;
    const out = { PREPARING: 0, READY: 0, LIVE: 0, PAUSED: 0, COMPLETED: 0, CANCELLED: 0 };
    for (const r of rows) out[deriveStatus(r.prep, r.run_state)] += Number(r.n);
    return out;
  }

  async broadcasts(): Promise<{ active: number; live: number; reconnecting: number }> {
    const rows = await this.prisma.client.$queryRaw<{ status: string; n: bigint }[]>`SELECT status::text AS status, count(*) AS n FROM broadcast_session WHERE status <> 'BROADCAST_ENDED' GROUP BY 1`;
    const n = (s: string) => Number(rows.find((r) => r.status === s)?.n ?? 0n);
    return { active: rows.reduce((a, r) => a + Number(r.n), 0), live: n("LIVE"), reconnecting: n("RECONNECTING") };
  }

  /** Connection test against the provider API (lists one room); never returns provider text. */
  async testProvider(): Promise<{ ok: boolean; code: string }> {
    if (!this.media.available) return { ok: false, code: "NOT_CONFIGURED" };
    try {
      await this.media.roomState("healthcheck-probe");
      return { ok: true, code: "OK" };
    } catch {
      return { ok: false, code: "PROVIDER_UNREACHABLE" };
    }
  }
}
