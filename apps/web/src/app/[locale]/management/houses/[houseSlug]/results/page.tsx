import type { Metadata } from "next";
import type { HistoricalResultRowDto, HouseResultRowDto, PageDto } from "@find/contracts";
import { Amount, EmptyState, PageHead, Panel } from "@find/ui";
import { Pager, pageOf, qsOf } from "@/components/admin/Pager";
import { formatMoney } from "@/i18n/format";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale, type SearchParamsPromise } from "@/lib/page";

type Params = Promise<{ locale: string; houseSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.adm.results.title, robots: { index: false } };
}

/** FIND operational awards and (separately) imported historical results. No settlement data. */
export default async function ResultsPage({ params, searchParams }: { params: Params; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug } = await params;
  const sp = await searchParams;
  const page = pageOf(sp.page);
  const hpage = pageOf(sp.hpage);
  const base = `/manage/houses/${encodeURIComponent(houseSlug)}`;
  const [ops, hist] = await Promise.all([authedGetOrNotFound<PageDto<HouseResultRowDto>>(`${base}/results`, { page, pageSize: 50 }), authedGetOrNotFound<PageDto<HistoricalResultRowDto>>(`${base}/results/historical`, { page: hpage, pageSize: 50 })]);
  const R = t.adm.results;
  const href = `/${locale}/management/houses/${houseSlug}/results`;
  return (
    <div className="f-stack">
      <PageHead title={R.title} />
      <Panel title={R.operational}>
        {ops.items.length ? (
          <div className="f-tablewrap">
            <table className="f-table" data-testid="results-operational">
              <tbody>
                {ops.items.map((r) => (
                  <tr key={`${r.auction.slug}/${r.lotNumber}`}>
                    <td>{r.auction.title}</td>
                    <td>
                      <bdi>{r.lotNumber}</bdi> · {r.lotTitle}
                    </td>
                    <td className="f-table__num">
                      <Amount>{formatMoney(r.hammer, locale)}</Amount>
                    </td>
                    <td>{r.winner?.name ?? "—"}</td>
                    <td>{r.status}</td>
                    <td>{new Date(r.closedAt).toLocaleString(locale === "he" ? "he-IL" : "en-GB")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState title={R.none} />
        )}
        <Pager page={ops.page} totalPages={ops.totalPages} href={(p) => qsOf(href, { page: p, hpage })} prev={t.adm.prev} next={t.adm.next} />
      </Panel>
      {hist.items.length ? (
        <Panel title={R.historical}>
          <div className="f-tablewrap">
            <table className="f-table" data-testid="results-historical">
              <tbody>
                {hist.items.map((r) => (
                  <tr key={`${r.auction.slug}/${r.lotNumber}`}>
                    <td>{r.auction.title}</td>
                    <td>
                      <bdi>{r.lotNumber}</bdi> · {r.lotTitle}
                    </td>
                    <td className="f-table__num">{r.soldPrice ? <Amount>{formatMoney(r.soldPrice, locale)}</Amount> : "—"}</td>
                    <td>{r.resultStatus ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={hist.page} totalPages={hist.totalPages} href={(p) => qsOf(href, { page, hpage: p })} prev={t.adm.prev} next={t.adm.next} />
        </Panel>
      ) : null}
    </div>
  );
}
