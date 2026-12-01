import type { Metadata } from "next";
import Link from "next/link";
import { Breadcrumbs, Icon, PageHead } from "@find/ui";
import { NoResults } from "@/components/catalog";
import { regionName } from "@/i18n/format";
import { api } from "@/lib/api";
import { resolveLocale, type LocaleParams } from "@/lib/page";
import { routes } from "@/lib/routes";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.houses.title };
}

/** Auction-house directory (Phase 04.7): a calm list — logo, name, place, number of sales. */
export default async function HousesPage({ params }: { params: LocaleParams }) {
  const { locale, t } = await resolveLocale(params);
  const houses = await api.houses();

  return (
    <>
      <Breadcrumbs label={t.a11y.breadcrumbs} linkAs={Link} items={[{ label: t.nav.home, href: routes.home(locale) }, { label: t.houses.title }]} />
      <PageHead title={t.houses.title} subtitle={t.houses.subtitle} />
      {houses.items.length ? (
        <ul className="f-houselist" data-testid="house-list">
          {houses.items.map((h) => {
            const place = [h.city, regionName(h.countryCode, locale)].filter(Boolean).join(", ");
            return (
              <li key={h.slug} className="f-houserow">
                <span className="f-houserow__logo" aria-hidden="true">
                  {/* eslint-disable-next-line @next/next/no-img-element -- logo thumbnail derivative, pre-sized */}
                  {h.logo ? <img src={h.logo.thumbnailUrl ?? h.logo.url} width={h.logo.width} height={h.logo.height} alt="" loading="lazy" decoding="async" /> : <span>{h.name.trim()[0]}</span>}
                </span>
                <span className="f-houserow__body">
                  <Link className="f-houserow__name" href={routes.house(locale, h.slug)}>
                    {h.name}
                  </Link>
                  {place ? <span className="f-houserow__place">{place}</span> : null}
                </span>
                <span className="f-houserow__count">{t.common.auctionsCount(h.auctionCount)}</span>
                <Icon name="arrow" size={16} />
              </li>
            );
          })}
        </ul>
      ) : (
        <NoResults title={t.auctions.emptyTitle} />
      )}
    </>
  );
}
