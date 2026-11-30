import type { Metadata } from "next";
import Link from "next/link";
import type { AdminHouseDto, PageDto } from "@find/contracts";
import { Badge, buttonClass, PageHead } from "@find/ui";
import { CreateHouseForm } from "@/components/admin/AdminForms";
import { Pager, pageOf, qsOf, str } from "@/components/admin/Pager";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale, type SearchParamsPromise } from "@/lib/page";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.adm.nav.houses, robots: { index: false } };
}

/** Auction houses: search, filters, pagination, creation. Historical profiles are labelled. */
export default async function AdminHousesPage({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  const sp = await searchParams;
  const q = str(sp.q);
  const status = str(sp.status);
  const kind = str(sp.kind);
  const page = pageOf(sp.page);
  const houses = await authedGetOrNotFound<PageDto<AdminHouseDto>>("/admin/houses", { q, status, kind, page, pageSize: 25 });
  const a = t.admin;
  const F = t.adm.filters;
  const base = `/${locale}/management/platform/houses`;
  return (
    <div className="f-stack">
      <PageHead title={a.houses} subtitle={a.housesLead} />
      <CreateHouseForm locale={locale} />
      <form className="f-inline" action={base} data-testid="houses-filter">
        <label className="f-visually-hidden" htmlFor="hq">
          {F.search}
        </label>
        <input id="hq" name="q" className="f-input" placeholder={F.search} defaultValue={q ?? ""} />
        <label className="f-visually-hidden" htmlFor="hs">
          {t.adm.users.status}
        </label>
        <select id="hs" name="status" className="f-select-input" defaultValue={status ?? ""}>
          <option value="">{F.all}</option>
          <option value="ACTIVE">{F.active}</option>
          <option value="SUSPENDED">{F.suspended}</option>
        </select>
        <label className="f-visually-hidden" htmlFor="hk">
          {t.adm.houses.kind}
        </label>
        <select id="hk" name="kind" className="f-select-input" defaultValue={kind ?? ""}>
          <option value="">{F.all}</option>
          <option value="OPERATIONAL">{F.operational}</option>
          <option value="HISTORICAL">{F.historical}</option>
        </select>
        <button type="submit" className={buttonClass({ size: "sm" })}>
          {F.apply}
        </button>
      </form>
      <div className="f-tablewrap">
        <table className="f-table" data-testid="admin-houses">
          <thead>
            <tr>
              <th scope="col">{a.cols.house}</th>
              <th scope="col">{a.cols.status}</th>
              <th scope="col">{a.cols.profile}</th>
              <th scope="col">{a.cols.members}</th>
              <th scope="col">{a.cols.auctions}</th>
              <th scope="col">
                <span className="f-visually-hidden">{t.ws.open}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {houses.items.map((h) => (
              <tr key={h.id}>
                <td>
                  <strong>{h.name}</strong>
                  <div className="f-meta">
                    <bdi>{h.slug}</bdi>
                  </div>
                  {h.isHistorical ? <Badge tone="neutral">{t.adm.houses.historicalBadge}</Badge> : null}
                </td>
                <td>
                  <Badge tone={h.status === "ACTIVE" ? "positive" : "negative"}>{h.status === "ACTIVE" ? a.active : a.suspended}</Badge>
                </td>
                <td>{h.publicationStatus === "PUBLISHED" ? t.settings.visible : t.settings.hidden}</td>
                <td className="f-table__num">
                  <bdi>
                    {h.memberCount}
                    {h.pendingInvitations ? ` (+${h.pendingInvitations})` : ""}
                  </bdi>
                </td>
                <td className="f-table__num">
                  <bdi>
                    {h.auctionCounts.PUBLISHED} / {Object.values(h.auctionCounts).reduce((x, y) => x + y, 0)}
                  </bdi>
                </td>
                <td>
                  <Link className={buttonClass({ size: "sm", variant: "outline" })} href={`${base}/${h.slug}`}>
                    {t.ws.open}
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={houses.page} totalPages={houses.totalPages} href={(p) => qsOf(base, { q, status, kind, page: p })} prev={t.adm.prev} next={t.adm.next} />
    </div>
  );
}
