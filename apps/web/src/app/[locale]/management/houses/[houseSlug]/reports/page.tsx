import type { Metadata } from "next";
import type { HouseReportDto } from "@find/contracts";
import { Amount, PageHead, Panel, Stat } from "@find/ui";
import { formatMoney } from "@/i18n/format";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

type Params = Promise<{ locale: string; houseSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.adm.reports.title, robots: { index: false } };
}

/** House reporting from actual data; totals per currency, never summed across currencies. */
export default async function ReportsPage({ params }: { params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug } = await params;
  const r = await authedGetOrNotFound<HouseReportDto>(`/manage/houses/${encodeURIComponent(houseSlug)}/reports`);
  const R = t.adm.reports;
  const n = (v: number) => <Amount>{v}</Amount>;
  return (
    <div className="f-stack" data-testid="house-reports">
      <PageHead title={R.title} subtitle={R.lead} />
      <div className="f-stats">
        <Stat label={R.auctions} value={n(r.auctions.total)} />
        <Stat label={R.lots} value={n(r.lots.total)} />
        <Stat label={R.sold} value={n(r.lots.sold)} />
        <Stat label={R.unsold} value={n(r.lots.unsold)} />
        <Stat label={R.withdrawn} value={n(r.lots.withdrawn)} />
        <Stat label={R.open} value={n(r.lots.open)} />
      </div>
      <Panel title={R.hammer}>
        <ul className="f-list" data-testid="report-hammer">
          {r.hammerTotals.map((h) => (
            <li key={h.currency}>
              <span>
                {R.awards}: {n(h.awards)}
              </span>
              <Amount>{formatMoney(h.total, locale)}</Amount>
            </li>
          ))}
        </ul>
      </Panel>
      <Panel title={R.registrations}>
        <div className="f-stats">
          <Stat label={R.registrations} value={n(r.registrations.total)} />
          <Stat label={R.approved} value={n(r.registrations.approved)} />
          <Stat label={R.pending} value={n(r.registrations.pending)} />
          <Stat label={R.declined} value={n(r.registrations.declined)} />
          <Stat label={R.bidders} value={n(r.registrations.distinctApprovedBidders)} />
        </div>
      </Panel>
      {r.historical.auctions ? (
        <Panel title={R.historical}>
          <ul className="f-list">
            {r.historical.totals.map((h) => (
              <li key={h.currency}>
                <span>{n(h.soldLots)}</span>
                <Amount>{formatMoney(h.total, locale)}</Amount>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
    </div>
  );
}
