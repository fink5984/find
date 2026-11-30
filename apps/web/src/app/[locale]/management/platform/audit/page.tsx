import type { Metadata } from "next";
import type { AuditEventDto, PageDto } from "@find/contracts";
import { Notice, PageHead } from "@find/ui";
import { ResultsPagination } from "@/components/catalog";
import { authedGetOrNotFound } from "@/lib/api";
import { formatShortDateTime } from "@/i18n/format";
import { resolveLocale, type SearchParamsPromise } from "@/lib/page";
import { parsePage } from "@/lib/search-params";

export const metadata: Metadata = { robots: { index: false } };

export default async function AdminAuditPage({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  const sp = await searchParams;
  const house = typeof sp.house === "string" && /^[a-z0-9-]{1,80}$/.test(sp.house) ? sp.house : undefined;
  const action = typeof sp.action === "string" && /^[a-z_.]{1,80}$/.test(sp.action) ? sp.action : undefined;
  const page = parsePage(typeof sp.page === "string" ? sp.page : undefined);
  const events = await authedGetOrNotFound<PageDto<AuditEventDto>>("/admin/audit", { house, action, page, pageSize: 50 });
  const c = t.admin.cols2;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <div className="f-stack">
      <PageHead title={t.admin.audit} subtitle={t.admin.auditLead} />
      <form method="get" className="f-toolbar-row">
        <input name="house" defaultValue={house} placeholder={t.admin.filterHouse} aria-label={t.admin.filterHouse} className="f-input f-input--ltr f-grow" />
        <input name="action" defaultValue={action} placeholder="auth. / auction. / team." aria-label={t.admin.filterAction} className="f-input f-input--ltr f-grow" />
        <button className="f-btn f-btn--outline" type="submit">
          {t.common.apply}
        </button>
      </form>
      {events.items.length === 0 ? <Notice>{t.ws.noActivity}</Notice> : null}
      <div className="f-tablewrap">
        <table className="f-table" data-testid="admin-audit">
          <thead>
            <tr>
              <th scope="col">{c.when}</th>
              <th scope="col">{c.actor}</th>
              <th scope="col">{c.house}</th>
              <th scope="col">{c.action}</th>
              <th scope="col">{c.target}</th>
            </tr>
          </thead>
          <tbody>
            {events.items.map((e) => (
              <tr key={e.id}>
                <td className="f-table__num">
                  <bdi>{formatShortDateTime(e.occurredAt, tz, locale)}</bdi>
                </td>
                <td>{e.actor ? e.actor.name : "—"}</td>
                <td>{e.house?.name ?? "—"}</td>
                <td>
                  <code dir="ltr">{e.action}</code>
                </td>
                <td>
                  <code dir="ltr" style={{ fontSize: 12 }}>
                    {e.targetType}
                  </code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ResultsPagination page={page} pageSize={50} total={events.total} totalPages={events.totalPages} hrefForPage={(p) => `/${locale}/management/platform/audit?${new URLSearchParams({ ...(house ? { house } : {}), ...(action ? { action } : {}), page: String(p) }).toString()}`} t={t} />
    </div>
  );
}
