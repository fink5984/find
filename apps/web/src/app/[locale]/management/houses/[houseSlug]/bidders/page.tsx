import type { Metadata } from "next";
import { REGISTRATION_STATUSES, type HouseDashboardDto, type ManageAuctionSummaryDto, type PageDto, type RegistrationDto } from "@find/contracts";
import { PageHead } from "@find/ui";
import { ResultsPagination } from "@/components/catalog";
import { BiddersManager } from "@/components/manage/BiddersManager";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale, type SearchParamsPromise } from "@/lib/page";
import { parsePage } from "@/lib/search-params";
import { ws } from "@/lib/routes";

type Params = Promise<{ locale: string; houseSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.bidders.title, robots: { index: false } };
}

export default async function BiddersPage({ params, searchParams }: { params: Params; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug } = await params;
  const sp = await searchParams;
  const status = REGISTRATION_STATUSES.find((s) => s === sp.status);
  const auction = typeof sp.auction === "string" && /^[a-z0-9-]{1,80}$/.test(sp.auction) ? sp.auction : undefined;
  const q = typeof sp.q === "string" ? sp.q.slice(0, 100) : undefined;
  const page = parsePage(typeof sp.page === "string" ? sp.page : undefined);
  const base = `/manage/houses/${encodeURIComponent(houseSlug)}`;
  const [regs, auctions, dash] = await Promise.all([
    authedGetOrNotFound<PageDto<RegistrationDto>>(`${base}/registrations`, { status, auction, q, page, pageSize: 25 }),
    authedGetOrNotFound<PageDto<ManageAuctionSummaryDto>>(`${base}/auctions`, { pageSize: 60 }),
    authedGetOrNotFound<HouseDashboardDto>(`${base}/dashboard`),
  ]);
  const href = (p: number) => `${ws.section(locale, houseSlug, "bidders")}?${new URLSearchParams({ ...(status ? { status } : {}), ...(auction ? { auction } : {}), ...(q ? { q } : {}), page: String(p) }).toString()}`;

  return (
    <>
      <PageHead title={t.bidders.title} subtitle={t.bidders.lead} />
      <form method="get" className="f-toolbar-row" role="search">
        <input name="q" defaultValue={q} placeholder={t.bidders.search} aria-label={t.bidders.search} className="f-input f-grow" />
        <select name="status" defaultValue={status ?? ""} className="f-select-input" style={{ inlineSize: "auto" }} aria-label={t.bidders.filterStatus}>
          <option value="">{t.bidders.all}</option>
          {REGISTRATION_STATUSES.map((s) => (
            <option key={s} value={s}>
              {t.regStatus[s]}
            </option>
          ))}
        </select>
        <select name="auction" defaultValue={auction ?? ""} className="f-select-input" style={{ inlineSize: "auto", maxInlineSize: 260 }} aria-label={t.bidders.filterAuction}>
          <option value="">{t.bidders.all}</option>
          {auctions.items.map((a) => (
            <option key={a.slug} value={a.slug}>
              {a.title}
            </option>
          ))}
        </select>
        <button className="f-btn f-btn--outline" type="submit">
          {t.common.apply}
        </button>
      </form>
      <BiddersManager locale={locale} houseSlug={houseSlug} items={regs.items} canReview={dash.permissions.includes("bidders.review") && dash.house.status === "ACTIVE"} />
      <ResultsPagination page={page} pageSize={25} total={regs.total} totalPages={regs.totalPages} hrefForPage={href} t={t} />
    </>
  );
}
