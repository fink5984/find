import type { Metadata } from "next";
import type { AdminAuctionRowDto, PageDto } from "@find/contracts";
import { Badge, buttonClass, PageHead } from "@find/ui";
import { Pager, pageOf, qsOf, str } from "@/components/admin/Pager";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale, type SearchParamsPromise } from "@/lib/page";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.adm.nav.auctions, robots: { index: false } };
}

/** Platform-wide auctions (read model). Operation happens in the house workspace / live studio. */
export default async function AdminAuctionsPage({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  const sp = await searchParams;
  const q = str(sp.q);
  const kind = str(sp.kind);
  const page = pageOf(sp.page);
  const list = await authedGetOrNotFound<PageDto<AdminAuctionRowDto>>("/admin/auctions", { q, kind, page, pageSize: 25 });
  const A = t.adm.auctions;
  const F = t.adm.filters;
  const base = `/${locale}/management/platform/auctions`;
  return (
    <div className="f-stack">
      <PageHead title={A.title} />
      <form className="f-inline" action={base}>
        <label className="f-visually-hidden" htmlFor="aq">
          {F.search}
        </label>
        <input id="aq" name="q" className="f-input" placeholder={F.search} defaultValue={q ?? ""} />
        <label className="f-visually-hidden" htmlFor="ak">
          {t.adm.houses.kind}
        </label>
        <select id="ak" name="kind" className="f-select-input" defaultValue={kind ?? ""}>
          <option value="">{F.all}</option>
          <option value="OPERATIONAL">{F.operational}</option>
          <option value="HISTORICAL">{F.historical}</option>
        </select>
        <button type="submit" className={buttonClass({ size: "sm" })}>
          {F.apply}
        </button>
      </form>
      <div className="f-tablewrap">
        <table className="f-table" data-testid="admin-auctions">
          <thead>
            <tr>
              <th scope="col">{t.ws.nav.auctions}</th>
              <th scope="col">{A.house}</th>
              <th scope="col">{A.format}</th>
              <th scope="col">{A.publication}</th>
              <th scope="col">{A.run}</th>
              <th scope="col">{A.lots}</th>
              <th scope="col">{A.engine}</th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((a) => (
              <tr key={`${a.house.slug}/${a.slug}`}>
                <td>
                  <strong>{a.title}</strong>
                  {a.isHistorical ? <Badge tone="neutral">{t.adm.houses.historicalBadge}</Badge> : null}
                </td>
                <td>{a.house.name}</td>
                <td>{t.status.format[a.format]}</td>
                <td>{t.pubStatus[a.publicationStatus] ?? a.publicationStatus}</td>
                <td>{t.runState[a.runState] ?? a.runState}</td>
                <td className="f-table__num">
                  <bdi>{a.lotCount}</bdi>
                </td>
                <td>{a.engineInitialised ? A.initialised : A.notInitialised}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={list.page} totalPages={list.totalPages} href={(p) => qsOf(base, { q, kind, page: p })} prev={t.adm.prev} next={t.adm.next} />
    </div>
  );
}
