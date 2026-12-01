import type { Metadata } from "next";
import Link from "next/link";
import type { AdminBroadcastRowDto, AdminBroadcastsDto } from "@find/contracts";
import { Badge, buttonClass, Notice, PageHead, Panel } from "@find/ui";
import type { Dictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale, type LocaleParams, type SearchParamsPromise } from "@/lib/page";
import { mgmt } from "@/lib/routes";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.mg.broadcasts.title };
}

function duration(s: number | null): string {
  if (s === null) return "—";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${String(m).padStart(2, "0")}` : `${m}m`;
}

function Rows({ rows, locale, t }: { rows: AdminBroadcastRowDto[]; locale: Locale; t: Dictionary }) {
  const B = t.mg.broadcasts;
  if (!rows.length) return <p className="f-meta">{B.none}</p>;
  return (
    <div className="f-tablewrap">
      <table className="f-table">
        <thead>
          <tr>
            <th scope="col">{B.cols.house}</th>
            <th scope="col">{B.cols.auction}</th>
            <th scope="col">{B.cols.status}</th>
            <th scope="col">{B.cols.mode}</th>
            <th scope="col">{B.cols.started}</th>
            <th scope="col">{B.cols.duration}</th>
            <th scope="col">{B.cols.viewers}</th>
            <th scope="col">{B.cols.interruptions}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{r.house.name}</td>
              <td>{r.auction.title}</td>
              <td>
                <Badge tone={r.status === "LIVE" ? "live" : r.status === "RECONNECTING" ? "negative" : "neutral"}>{r.status}</Badge>
              </td>
              <td>{r.publisherMode}</td>
              <td>{r.startedAt ? new Date(r.startedAt).toLocaleString(locale === "he" ? "he-IL" : "en-GB", { dateStyle: "short", timeStyle: "short" }) : "—"}</td>
              <td>{duration(r.durationSeconds)}</td>
              <td>{r.viewers ?? <span className="f-meta">{B.notMeasured}</span>}</td>
              <td>{r.interruptions}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Super Admin → integrations → broadcasting (Phase 04.6). Measured data only; secrets never shown. */
export default async function BroadcastsAdminPage({ params, searchParams }: { params: LocaleParams; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  const test = (await searchParams).test === "1";
  const d = await authedGetOrNotFound<AdminBroadcastsDto>("/admin/system/broadcasts", { test: test ? "1" : undefined });
  const B = t.mg.broadcasts;
  const flag = (v: boolean) => <Badge tone={v ? "positive" : "neutral"}>{v ? B.configured : B.notConfigured}</Badge>;
  return (
    <>
      <PageHead title={B.title} subtitle={B.lead} />
      <Panel title={`${B.provider}: ${d.provider}`} action={d.configured ? <Link className={buttonClass({ size: "sm", variant: "outline" })} href={`${mgmt.platform(locale, "broadcasts")}?test=1`} data-testid="broadcast-test">{B.test}</Link> : null}>
        {d.connection ? <Notice tone={d.connection.ok ? "success" : "error"}>{d.connection.ok ? B.testOk : B.testFailed(d.connection.code)}</Notice> : null}
        {!d.configured ? <Notice tone="warning">{B.setupHelp}</Notice> : null}
        <dl className="f-kv" data-testid="broadcast-config">
          <dt>LIVEKIT_URL</dt>
          <dd>{flag(d.config.url)}</dd>
          <dt>LIVEKIT_PUBLIC_URL</dt>
          <dd>{flag(d.config.publicUrl)}</dd>
          <dt>LIVEKIT_API_KEY</dt>
          <dd>{flag(d.config.apiKey)}</dd>
          <dt>LIVEKIT_API_SECRET</dt>
          <dd>{flag(d.config.apiSecret)}</dd>
          <dt>{B.ingress}</dt>
          <dd>
            <Badge tone={d.config.ingressEnabled ? "positive" : "neutral"}>{d.config.ingressEnabled ? B.yes : B.no}</Badge>
          </dd>
          <dt>{B.recording}</dt>
          <dd>
            <Badge tone={d.config.recordingEnabled ? "positive" : "neutral"}>{d.config.recordingEnabled ? B.yes : B.no}</Badge>
          </dd>
          <dt>LIVE_ROOM_PREFIX</dt>
          <dd>
            <code>{d.config.roomPrefix}</code>
          </dd>
        </dl>
      </Panel>
      <Panel title={B.active}>
        <Rows rows={d.active} locale={locale} t={t} />
      </Panel>
      <Panel title={B.usage(d.usageWindowDays)}>
        <p className="f-meta">{B.usageNote}</p>
        {d.usage.length ? (
          <div className="f-tablewrap">
            <table className="f-table" data-testid="broadcast-usage">
              <thead>
                <tr>
                  <th scope="col">{B.usageCols.house}</th>
                  <th scope="col">{B.usageCols.broadcasts}</th>
                  <th scope="col">{B.usageCols.minutes}</th>
                  <th scope="col">{B.usageCols.viewerMinutes}</th>
                  <th scope="col">{B.usageCols.peak}</th>
                </tr>
              </thead>
              <tbody>
                {d.usage.map((u) => (
                  <tr key={u.house.slug}>
                    <td>{u.house.name}</td>
                    <td>{u.broadcasts}</td>
                    <td>{u.broadcastMinutes}</td>
                    <td>{u.viewerMinutes}</td>
                    <td>{u.peakViewers}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="f-meta">{B.none}</p>
        )}
      </Panel>
      <Panel title={B.history}>
        <Rows rows={d.history} locale={locale} t={t} />
      </Panel>
    </>
  );
}
