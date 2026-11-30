/**
 * Platform-level live statistics (measured from PostgreSQL; never estimated). Used by the
 * Super Admin overview and system health.
 */
import { Inject, Injectable } from "@nestjs/common";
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
  ) {}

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
