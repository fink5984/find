import type { Metadata } from "next";
import Link from "next/link";
import { Breadcrumbs, PageHead } from "@find/ui";
import { NoResults } from "@/components/catalog";
import { regionName } from "@/i18n/format";
import { api } from "@/lib/api";
import { resolveLocale, type LocaleParams } from "@/lib/page";
import { routes } from "@/lib/routes";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.houses.title };
}

export default async function HousesPage({ params }: { params: LocaleParams }) {
  const { locale, t } = await resolveLocale(params);
  const houses = await api.houses();

  return (
    <>
      <Breadcrumbs label={t.a11y.breadcrumbs} linkAs={Link} items={[{ label: t.nav.home, href: routes.home(locale) }, { label: t.houses.title }]} />
      <PageHead title={t.houses.title} subtitle={t.houses.subtitle} />
      {houses.items.length ? (
        <ul className="f-houses" data-testid="house-list">
          {houses.items.map((h) => (
            <li key={h.slug} className="f-housecard">
              <div className="f-eyebrow">{[h.city, regionName(h.countryCode, locale)].filter(Boolean).join(", ")}</div>
              <h2>
                <Link href={routes.house(locale, h.slug)}>{h.name}</Link>
              </h2>
              <div className="f-muted">
                {t.common.auctionsCount(h.auctionCount)}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <NoResults title={t.auctions.emptyTitle} />
      )}
    </>
  );
}
