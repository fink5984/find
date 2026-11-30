import type { Metadata } from "next";
import Link from "next/link";
import { AUCTION_PUBLICATION_STATUSES, type HouseDashboardDto, type ManageAuctionSummaryDto, type PageDto } from "@find/contracts";
import { buttonClass, FilterChips, Icon, Notice, PageHead } from "@find/ui";
import { ResultsPagination } from "@/components/catalog";
import { AuctionsTable } from "@/components/manage/shared";
import { authedGetOrNotFound } from "@/lib/api";
import { parsePage } from "@/lib/search-params";
import { resolveLocale, type SearchParamsPromise } from "@/lib/page";
import { ws } from "@/lib/routes";

type Params = Promise<{ locale: string; houseSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.ws.nav.auctions, robots: { index: false } };
}

export default async function AuctionsListPage({ params, searchParams }: { params: Params; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug } = await params;
  const sp = await searchParams;
  const status = AUCTION_PUBLICATION_STATUSES.find((s) => s === sp.status);
  const page = parsePage(typeof sp.page === "string" ? sp.page : undefined);
  const base = `/manage/houses/${encodeURIComponent(houseSlug)}`;
  const [list, dash] = await Promise.all([
    authedGetOrNotFound<PageDto<ManageAuctionSummaryDto>>(`${base}/auctions`, { status, page, pageSize: 25 }),
    authedGetOrNotFound<HouseDashboardDto>(`${base}/dashboard`),
  ]);
  const href = (s?: string, p = 1) => `${ws.section(locale, houseSlug, "auctions")}?${new URLSearchParams({ ...(s ? { status: s } : {}), ...(p > 1 ? { page: String(p) } : {}) }).toString()}`;
  const canCreate = dash.permissions.includes("auction.edit") && dash.house.status === "ACTIVE";

  return (
    <>
      <PageHead
        title={t.ws.nav.auctions}
        subtitle={t.ws.auctionsLead}
        action={
          canCreate ? (
            <Link className={buttonClass()} href={ws.newAuction(locale, houseSlug)} data-testid="new-auction">
              <Icon name="plus" size={17} /> {t.ws.newAuction}
            </Link>
          ) : null
        }
      />
      <FilterChips
        label={t.ws.columns.status}
        linkAs={Link}
        options={[{ key: "all", href: href(), label: t.ws.allStatuses, active: !status }, ...AUCTION_PUBLICATION_STATUSES.map((s) => ({ key: s, href: href(s), label: t.pubStatus[s], active: status === s }))]}
      />
      {list.items.length ? <AuctionsTable items={list.items} locale={locale} t={t} houseSlug={houseSlug} /> : <Notice>{t.auctions.emptyTitle}</Notice>}
      <ResultsPagination page={page} pageSize={25} total={list.total} totalPages={list.totalPages} hrefForPage={(p) => href(status, p)} t={t} />
    </>
  );
}
