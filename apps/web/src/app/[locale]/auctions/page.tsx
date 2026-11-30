import type { Metadata } from "next";
import Link from "next/link";
import { Breadcrumbs, FilterChips, PageHead } from "@find/ui";
import { AuctionGrid, NoResults, ResultsPagination } from "@/components/catalog";
import { api } from "@/lib/api";
import { resolveLocale, type LocaleParams, type SearchParamsPromise } from "@/lib/page";
import { routes } from "@/lib/routes";
import { parseAuctionList } from "@/lib/search-params";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.auctions.title };
}

const PAGE_SIZE = 12;

export default async function AuctionsPage({ params, searchParams }: { params: LocaleParams; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  const state = parseAuctionList(await searchParams);
  const [auctions, houses] = await Promise.all([api.auctions({ ...state, pageSize: PAGE_SIZE }), api.houses()]);

  const href = (change: Partial<typeof state>) => {
    const next = { ...state, page: 1, ...change };
    // The sort default depends on the time window; don't carry the old default across.
    const sort = change.when && change.when !== state.when ? undefined : next.sort === (next.when === "past" ? "starts_latest" : "starts_soon") ? undefined : next.sort;
    return routes.auctions(locale, { house: next.house, when: next.when, sort, page: next.page });
  };

  return (
    <>
      <Breadcrumbs label={t.a11y.breadcrumbs} linkAs={Link} items={[{ label: t.nav.home, href: routes.home(locale) }, { label: t.auctions.title }]} />
      <PageHead title={t.auctions.title} subtitle={state.when === "past" ? t.auctions.subtitlePast : t.auctions.subtitleUpcoming} />
      <FilterChips
        label={t.a11y.timeWindow}
        linkAs={Link}
        options={(["upcoming", "past"] as const).map((w) => ({ key: w, href: href({ when: w }), label: t.when[w], active: state.when === w }))}
      />
      <FilterChips
        label={t.a11y.auctionsFilter}
        linkAs={Link}
        options={[
          { key: "all", href: href({ house: undefined }), label: t.auctions.clearHouse, active: !state.house },
          ...houses.items.map((h) => ({ key: h.slug, href: href({ house: h.slug }), label: h.name, active: state.house === h.slug })),
        ]}
      />
      {auctions.items.length ? (
        <AuctionGrid auctions={auctions.items} locale={locale} t={t} />
      ) : (
        <NoResults title={t.auctions.emptyTitle} body={t.auctions.emptyBody} />
      )}
      <ResultsPagination
        page={state.page}
        pageSize={PAGE_SIZE}
        total={auctions.total}
        totalPages={auctions.totalPages}
        hrefForPage={(p) => href({ page: p })}
        t={t}
      />
    </>
  );
}
