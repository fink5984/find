import type { Metadata } from "next";
import Link from "next/link";
import { AUCTION_WHEN, LOT_SORTS, PAGINATION } from "@find/contracts";
import { Breadcrumbs, FilterChips, FilterList, PageHead, SearchForm } from "@find/ui";
import { SaveSearchForm } from "@/components/account/FollowSearchPanels";
import { LotGrid, NoResults, ResultsPagination } from "@/components/catalog";
import { ViewToggle } from "@/components/ViewToggle";
import { getMe } from "@/lib/session";
import { lotView } from "@/lib/view-pref";
import { SortSelect } from "@/components/SortSelect";
import { api } from "@/lib/api";
import { resolveLocale, type LocaleParams, type SearchParamsPromise } from "@/lib/page";
import { routes } from "@/lib/routes";
import { parseLotSearch, type LotSearchState } from "@/lib/search-params";

export async function generateMetadata({ params, searchParams }: { params: LocaleParams; searchParams: SearchParamsPromise }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  const { q } = parseLotSearch(await searchParams);
  return { title: q ? t.lots.resultsFor(q) : t.lots.title };
}

const PAGE_SIZE = PAGINATION.defaultPageSize;

export default async function LotsPage({ params, searchParams }: { params: LocaleParams; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  const state = parseLotSearch(await searchParams);
  const apiQuery = (when: LotSearchState["when"]) => ({ q: state.q, category: state.category, house: state.house, when, sort: state.sort, page: state.page, pageSize: PAGE_SIZE });
  const [first, categories, houses, me, view] = await Promise.all([api.lots(apiQuery(state.when)), api.categories(), api.houses(), getMe().catch(() => null), lotView()]);
  // Automatic window: upcoming lots, or — when nothing is upcoming — lots of past sales.
  const fallBack = !state.whenExplicit && first.total === 0;
  const when: LotSearchState["when"] = fallBack ? "past" : state.when;
  const results = fallBack ? await api.lots(apiQuery("past")) : first;

  /** URL for the current state with some keys changed; filter changes reset to page 1. An automatic window stays automatic. */
  type Change = Partial<Omit<LotSearchState, "whenExplicit">>;
  const query = { q: state.q, category: state.category, house: state.house, when: state.whenExplicit ? state.when : undefined, sort: state.sort, page: state.page };
  const href = (change: Change) => routes.lots(locale, { ...query, page: 1, ...change });
  const hasFilters = Boolean(state.q || state.category || state.house || (state.whenExplicit && state.when !== "upcoming"));

  const categoryOptions = [
    { key: "all", href: href({ category: undefined }), label: t.common.all, active: !state.category },
    ...categories.map((c) => ({ key: c.slug, href: href({ category: c.slug }), label: c.name[locale], count: c.lotCount, active: state.category === c.slug })),
  ];
  const houseOptions = [
    { key: "all", href: href({ house: undefined }), label: t.common.all, active: !state.house },
    ...houses.items.map((h) => ({ key: h.slug, href: href({ house: h.slug }), label: h.name, active: state.house === h.slug })),
  ];
  const whenOptions = AUCTION_WHEN.map((w) => ({ key: w, href: href({ when: w }), label: t.when[w], active: when === w }));

  return (
    <>
      <Breadcrumbs label={t.a11y.breadcrumbs} linkAs={Link} items={[{ label: t.nav.home, href: routes.home(locale) }, { label: t.nav.lots }]} />
      <PageHead
        title={state.q ? t.lots.resultsFor(state.q) : t.lots.title}
        subtitle={
          <span className="f-results-count" data-testid="results-count">
            {t.common.lotsCount(results.total)}
          </span>
        }
      />
      <div className="f-page-search">
        <SearchForm
          variant="page"
          action={`/${locale}/lots`}
          label={t.header.searchLabel}
          placeholder={t.header.searchPlaceholder}
          submitLabel={t.header.searchSubmit}
          defaultValue={state.q}
          hidden={{ category: state.category, house: state.house, when: query.when, sort: state.sort === "catalog" ? undefined : state.sort }}
        />
      </div>

      <div className="f-catalog">
        <aside className="f-side" aria-label={t.lots.filtersTitle}>
          <div className="f-mobile-only">
            <FilterChips label={t.a11y.categories} options={categoryOptions} linkAs={Link} />
            <FilterChips label={t.a11y.timeWindow} options={whenOptions} linkAs={Link} />
          </div>
          <div className="f-side__group f-side__group--desktop">
            <h2>{t.lots.categoryTitle}</h2>
            <FilterList options={categoryOptions} linkAs={Link} />
          </div>
          <div className="f-side__group f-side__group--desktop">
            <h2>{t.a11y.timeWindow}</h2>
            <FilterList options={whenOptions} linkAs={Link} />
          </div>
          <div className="f-side__group f-side__group--desktop">
            <h2>{t.lots.houseTitle}</h2>
            <FilterList options={houseOptions} linkAs={Link} />
          </div>
        </aside>

        <div>
          <div className="f-toolbar">
            {hasFilters ? (
              <Link href={routes.lots(locale)} className="f-textbtn">
                {t.common.clearFilters}
              </Link>
            ) : (
              <span />
            )}
            {me ? <SaveSearchForm locale={locale} criteria={{ q: state.q, category: state.category, house: state.house, when: state.whenExplicit && state.when !== "all" ? state.when : undefined }} /> : null}
            <ViewToggle view={view} labels={t.cat.view} />
            <SortSelect
              action={`/${locale}/lots`}
              label={t.common.sortLabel}
              applyLabel={t.common.apply}
              value={state.sort}
              options={LOT_SORTS.map((s) => ({ value: s, label: t.sort[s] }))}
              hidden={{ q: state.q, category: state.category, house: state.house, when: query.when }}
            />
          </div>
          {results.items.length ? (
            <LotGrid lots={results.items} locale={locale} t={t} headingLevel="h2" view={view} />
          ) : (
            <NoResults title={t.lots.emptyTitle} body={t.lots.emptyBody} clearHref={hasFilters ? routes.lots(locale) : undefined} clearLabel={t.common.clearFilters} />
          )}
          <ResultsPagination
            page={state.page}
            pageSize={PAGE_SIZE}
            total={results.total}
            totalPages={results.totalPages}
            hrefForPage={(p) => routes.lots(locale, { ...query, page: p })}
            t={t}
          />
        </div>
      </div>
    </>
  );
}
