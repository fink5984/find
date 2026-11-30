import type { Metadata } from "next";
import type { SystemHealthDto } from "@find/contracts";
import { Badge, PageHead, Panel } from "@find/ui";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.adm.nav.health, robots: { index: false } };
}

/** Measured operational health (this API instance); no confidential bid data. */
export default async function AdminHealthPage({ params }: { params: Promise<{ locale: string }> }) {
  const { t } = await resolveLocale(params);
  const h = await authedGetOrNotFound<SystemHealthDto>("/admin/system/health");
  const H = t.adm.health;
  const S = t.adm.status;
  const badge = (s: string) => <Badge tone={s === "UP" ? "positive" : s === "DOWN" ? "negative" : "neutral"}>{S[s] ?? s}</Badge>;
  const kv = (rows: [string, unknown][]) => (
    <dl className="f-kv">
      {rows.flatMap(([k, v]) => [
        <dt key={`${k}-k`}>{k}</dt>,
        <dd key={`${k}-v`}>
          <bdi>{v === null || v === undefined ? "—" : String(v)}</bdi>
        </dd>,
      ])}
    </dl>
  );
  return (
    <div className="f-stack" data-testid="admin-health">
      <PageHead title={H.title} subtitle={H.lead} />
      <div className="f-split">
        <Panel title={H.database} action={badge(h.database.status)}>{kv([["ms", h.database.latencyMs], [H.uptime, h.instance.uptimeSeconds], ["env", h.instance.nodeEnv]])}</Panel>
        <Panel title={H.engine} action={badge(h.engine.status)}>{kv([[H.failures, h.engine.unexpectedFailures]])}</Panel>
      </div>
      <div className="f-split">
        <Panel title={H.outbox} action={badge(h.outbox.status)}>{kv([[H.pending, h.outbox.pending], [H.failed, h.outbox.failed], [H.leased, h.outbox.leased], [H.oldest, h.outbox.oldestPendingAgeMs]])}</Panel>
        <Panel title={H.realtime} action={badge(h.realtime.status)}>{kv([["enabled", h.realtime.enabled], ["listener", h.realtime.listenerConnected]])}</Panel>
      </div>
      <div className="f-split">
        <Panel title={H.live} action={badge(h.liveSessions.status)}>{kv([[H.liveNow, h.liveSessions.live], [H.paused, h.liveSessions.paused], ["listener", h.liveSessions.listenerConnected]])}</Panel>
        <Panel title={H.broadcast} action={badge(h.broadcast.status)}>{kv([[H.provider, h.broadcast.provider], [H.active, h.broadcast.active], ["LIVE", h.broadcast.live], [H.reconnecting, h.broadcast.reconnecting]])}</Panel>
      </div>
      <div className="f-split">
        <Panel title={H.jobs} action={badge(h.jobs.status)}>{kv([["enabled", h.jobs.enabled], [H.lastTick, h.jobs.lastTickAt], [H.lastError, h.jobs.lastError]])}</Panel>
        <Panel title={H.email} action={badge(h.email.status)}>{kv([["transport", h.email.transport], [H.sent, h.email.last24h.sent], [H.captured, h.email.last24h.captured], [H.failed, h.email.last24h.failed], [H.queued, h.email.last24h.queued]])}</Panel>
      </div>
      <Panel title={H.metrics}>
        <pre className="f-meta" style={{ whiteSpace: "pre-wrap", direction: "ltr" }}>{JSON.stringify(h.engine.metrics, null, 2)}</pre>
      </Panel>
    </div>
  );
}
