import type { Metadata } from "next";
import Link from "next/link";
import type { AdminOverviewDto } from "@find/contracts";
import { Amount, Badge, Notice, PageHead, Panel, Stat } from "@find/ui";
import { formatMoney } from "@/i18n/format";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.adm.overview.title, robots: { index: false } };
}

/** Super Admin dashboard: real aggregates; historical imports separated from FIND results. */
export default async function AdminOverviewPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale, t } = await resolveLocale(params);
  const o = await authedGetOrNotFound<AdminOverviewDto>("/admin/overview");
  const O = t.adm.overview;
  const n = (v: number) => <Amount>{v}</Amount>;
  return (
    <div className="f-stack" data-testid="admin-overview">
      <PageHead title={O.title} subtitle={O.lead} />
      <div className="f-stats">
        <Stat label={O.houses} value={n(o.houses.total)} />
        <Stat label={O.housesActive} value={n(o.houses.active)} />
        <Stat label={O.housesSuspended} value={n(o.houses.suspended)} />
        <Stat label={O.housesHistorical} value={n(o.houses.historicalProfiles)} />
        <Stat label={O.users} value={n(o.users.registered)} />
        <Stat label={O.usersVerified} value={n(o.users.verified)} />
        <Stat label={O.auctionsUpcoming} value={n(o.auctions.upcoming)} />
        <Stat label={O.auctionsActive} value={n(o.auctions.active)} />
        <Stat label={O.auctionsCompleted} value={n(o.auctions.completed)} />
        <Stat label={O.lotsPublished} value={n(o.lots.publishedOperational)} />
      </div>
      <div className="f-split">
        <Panel title={O.operational}>
          {o.operationalSales.length ? (
            <ul className="f-list" data-testid="operational-sales">
              {o.operationalSales.map((s) => (
                <li key={s.currency}>
                  <span>
                    {O.awards}: <Amount>{s.awards}</Amount>
                  </span>
                  <Amount>{formatMoney(s.hammerTotal, locale)}</Amount>
                </li>
              ))}
            </ul>
          ) : (
            <p>{O.none}</p>
          )}
        </Panel>
        <Panel title={O.historical}>
          {o.historicalSales.length ? (
            <ul className="f-list" data-testid="historical-sales">
              {o.historicalSales.map((s) => (
                <li key={s.currency}>
                  <span>
                    {O.soldLots}: <Amount>{s.soldLots}</Amount>
                  </span>
                  <Amount>{formatMoney(s.soldTotal, locale)}</Amount>
                </li>
              ))}
            </ul>
          ) : (
            <p>{O.none}</p>
          )}
        </Panel>
      </div>
      <div className="f-split">
        <Panel title={O.tasks}>
          {o.pendingTasks.length ? (
            <ul className="f-list">
              {o.pendingTasks.map((x) => (
                <li key={x.code}>
                  <span>{t.adm.tasks[x.code] ?? x.code}</span>
                  <Badge tone="negative">
                    <Amount>{x.count}</Amount>
                  </Badge>
                </li>
              ))}
            </ul>
          ) : (
            <Notice tone="success">{O.noTasks}</Notice>
          )}
        </Panel>
        <Panel title={O.engine}>
          <dl className="f-kv">
            <dt>{t.adm.health.pending}</dt>
            <dd>{n(o.engine.outboxPending)}</dd>
            <dt>{t.adm.health.failed}</dt>
            <dd>{n(o.engine.outboxFailed)}</dd>
            <dt>{t.adm.health.realtime}</dt>
            <dd>{o.engine.realtimeListenerConnected ? t.adm.status.UP : t.adm.status.DOWN}</dd>
            <dt>{t.adm.health.failures}</dt>
            <dd>{n(o.engine.unexpectedFailures)}</dd>
          </dl>
          <h3>{O.live}</h3>
          <dl className="f-kv" data-testid="overview-live">
            <dt>{t.live.status.LIVE}</dt>
            <dd>{n(o.liveSessions.live)}</dd>
            <dt>{t.live.status.PAUSED}</dt>
            <dd>{n(o.liveSessions.paused)}</dd>
            <dt>{t.live.status.READY}</dt>
            <dd>{n(o.liveSessions.ready)}</dd>
            <dt>{t.adm.health.broadcast}</dt>
            <dd>
              {n(o.liveSessions.broadcastsLive)} · {o.liveSessions.mediaProvider}
            </dd>
          </dl>
        </Panel>
      </div>
      <Panel title={O.recent} action={<Link href={`/${locale}/management/platform/audit`}>{t.adm.nav.audit}</Link>}>
        <ul className="f-list">
          {o.recentActivity.map((e) => (
            <li key={e.id}>
              <span>
                <bdi>{e.action}</bdi> · {e.actor?.name ?? "—"}
              </span>
              <time dateTime={e.occurredAt}>{new Date(e.occurredAt).toLocaleString(locale === "he" ? "he-IL" : "en-GB")}</time>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}
