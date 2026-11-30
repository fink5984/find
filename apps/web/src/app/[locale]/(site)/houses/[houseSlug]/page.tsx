import type { Metadata } from "next";
import Link from "next/link";
import { Amount, Breadcrumbs, Eyebrow, Icon, SectionHeader } from "@find/ui";
import { FollowButton } from "@/components/account/FollowSearchPanels";
import { AuctionGrid, NoResults } from "@/components/catalog";
import { getMe } from "@/lib/session";
import { regionName } from "@/i18n/format";
import { api } from "@/lib/api";
import { resolveLocale } from "@/lib/page";
import { routes } from "@/lib/routes";

type Params = Promise<{ locale: string; houseSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { houseSlug } = await params;
  const house = await api.house(houseSlug);
  return { title: house.name, description: house.description ?? undefined };
}

export default async function HousePage({ params }: { params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug } = await params;
  const [house, upcoming, past] = await Promise.all([
    api.house(houseSlug),
    api.auctions({ house: houseSlug, when: "upcoming", sort: "starts_soon", pageSize: 6 }),
    api.auctions({ house: houseSlug, when: "past", sort: "starts_latest", pageSize: 6 }),
  ]);
  const me = await getMe().catch(() => null);
  const place = [house.city, regionName(house.countryCode, locale)].filter(Boolean).join(", ");

  return (
    <>
      <Breadcrumbs
        label={t.a11y.breadcrumbs}
        linkAs={Link}
        items={[{ label: t.nav.home, href: routes.home(locale) }, { label: t.nav.houses, href: routes.houses(locale) }, { label: house.name }]}
      />
      <section className="f-profile" aria-labelledby="house-title">
        <div>
          {house.logo ? <img className="f-profile__logo" src={house.logo.url} width={house.logo.width} height={house.logo.height} alt={house.name} /> : null}
          <Eyebrow>{t.nav.houses}</Eyebrow>
          <h1 id="house-title">{house.name}</h1>
          <FollowButton locale={locale} houseSlug={house.slug} signedIn={!!me} />
          {house.description ? <p>{house.description}</p> : null}
        </div>
        <dl className="f-facts">
          {place ? (
            <>
              <dt>{t.houses.location}</dt>
              <dd>{place}</dd>
            </>
          ) : null}
          <dt>{t.houses.timezone}</dt>
          <dd>
            <bdi>{house.timezone}</bdi>
          </dd>
          <dt>{t.houses.auctions}</dt>
          <dd>
            <Amount>{house.auctionCount}</Amount>
          </dd>
        </dl>
      </section>

      <section className="f-section" aria-labelledby="house-upcoming">
        <SectionHeader
          id="house-upcoming"
          title={t.houses.upcomingTitle}
          action={
            <Link href={routes.auctions(locale, { house: house.slug })} className="f-textbtn">
              {t.houses.allAuctionsOfHouse} <Icon name="arrow" />
            </Link>
          }
        />
        {upcoming.items.length ? <AuctionGrid auctions={upcoming.items} locale={locale} t={t} /> : <NoResults title={t.houses.noUpcoming} />}
      </section>

      {past.items.length ? (
        <section className="f-section" aria-labelledby="house-past">
          <SectionHeader id="house-past" title={t.houses.pastTitle} />
          <AuctionGrid auctions={past.items} locale={locale} t={t} />
        </section>
      ) : null}
    </>
  );
}
