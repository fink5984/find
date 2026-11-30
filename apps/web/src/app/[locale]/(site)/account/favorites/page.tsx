import type { Metadata } from "next";
import Link from "next/link";
import { FAVORITE_WHEN, type FavoriteDto, type FavoriteWhen, type PageDto } from "@find/contracts";
import { PageHead } from "@find/ui";
import { LotGrid, NoResults, ResultsPagination } from "@/components/catalog";
import { authedGet } from "@/lib/api";
import { resolveLocale, type LocaleParams, type SearchParamsPromise } from "@/lib/page";
import { accountRoutes, qs } from "@/lib/routes";
import { parsePage } from "@/lib/search-params";
import { requireMe } from "@/lib/session";
import { lotView } from "@/lib/view-pref";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.me.favorites.title, robots: { index: false } };
}

const PAGE_SIZE = 24;

/** Account favourites (database-backed, all devices): status and result shown per lot. */
export default async function FavoritesPage({ params, searchParams }: { params: LocaleParams; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  await requireMe(locale, accountRoutes.favorites(locale));
  const sp = await searchParams;
  const when: FavoriteWhen = (FAVORITE_WHEN as readonly string[]).includes(String(sp.when)) ? (sp.when as FavoriteWhen) : "all";
  const page = parsePage(typeof sp.page === "string" ? sp.page : undefined);
  const [list, view] = await Promise.all([authedGet<PageDto<FavoriteDto>>("/me/favorites", { when, page, pageSize: PAGE_SIZE }), lotView()]);
  const base = accountRoutes.favorites(locale);
  const F = t.me.favorites;
  return (
    <>
      <PageHead title={F.title} subtitle={F.lead} />
      <ul className="f-filters" aria-label={F.title}>
        {FAVORITE_WHEN.map((w) => (
          <li key={w}>
            <Link className="f-chip" href={`${base}${qs({ when: w }, { when: "all" })}`} aria-current={w === when ? "true" : undefined}>
              {F.when[w]}
            </Link>
          </li>
        ))}
      </ul>
      {list.items.length ? <LotGrid lots={list.items.map((f) => f.lot)} locale={locale} t={t} view={view} /> : <NoResults title={F.empty} />}
      <ResultsPagination page={page} pageSize={PAGE_SIZE} total={list.total} totalPages={list.totalPages} hrefForPage={(p) => `${base}${qs({ when, page: p }, { when: "all", page: 1 })}`} t={t} />
    </>
  );
}
