import type { Metadata } from "next";
import Link from "next/link";
import { Breadcrumbs, Icon, SectionHeader } from "@find/ui";
import { FollowButton } from "@/components/account/FollowSearchPanels";
import { AuctionGrid } from "@/components/catalog";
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

/**
 * Auction-house storefront (Phase 04.7): a page the house can send to its own clients. Banner and
 * logo only when uploaded (never invented), then the sales: current and upcoming first, then the
 * catalogues of past sales.
 */
export default async function HousePage({ params }: { params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug } = await params;
  const [house, upcoming, past] = await Promise.all([
    api.house(houseSlug),
    api.auctions({ house: houseSlug, when: "upcoming", sort: "starts_soon", pageSize: 6 }),
    api.auctions({ house: houseSlug, when: "past", sort: "starts_latest", pageSize: 12 }),
  ]);
  const me = await getMe().catch(() => null);
  const place = [house.city, regionName(house.countryCode, locale)].filter(Boolean).join(", ");
  let website: string | null = null;
  try {
    website = house.websiteUrl ? new URL(house.websiteUrl).host.replace(/^www\./, "") : null;
  } catch {
    website = null;
  }

  return (
    <>
      <Breadcrumbs
        label={t.a11y.breadcrumbs}
        linkAs={Link}
        items={[{ label: t.nav.home, href: routes.home(locale) }, { label: t.nav.houses, href: routes.houses(locale) }, { label: house.name }]}
      />
      {house.cover ? (
        <div className="f-housecover">
          {/* eslint-disable-next-line @next/next/no-img-element -- display derivative, pre-sized */}
          <img src={house.cover.url} width={house.cover.width} height={house.cover.height} alt="" fetchPriority="high" />
        </div>
      ) : null}
      <header className="f-househead" aria-labelledby="house-title">
        {house.logo ? (
          <span className="f-househead__logo">
            {/* eslint-disable-next-line @next/next/no-img-element -- display derivative, pre-sized */}
            <img src={house.logo.url} width={house.logo.width} height={house.logo.height} alt="" />
          </span>
        ) : null}
        <div className="f-househead__body">
          <h1 id="house-title" dir="auto">
            {house.name}
          </h1>
          <ul className="f-salehead__facts">
            {place ? <li>{place}</li> : null}
            <li>{t.common.auctionsCount(house.auctionCount)}</li>
            {website && house.websiteUrl ? (
              <li>
                <a href={house.websiteUrl} target="_blank" rel="noopener noreferrer">
                  <bdi>{website}</bdi>
                </a>
              </li>
            ) : null}
          </ul>
        </div>
        <div className="f-househead__actions">
          <FollowButton locale={locale} houseSlug={house.slug} signedIn={!!me} />
        </div>
      </header>
      {house.description ? <p className="f-househead__desc" dir="auto">{house.description}</p> : null}

      <section className="f-section" aria-labelledby="house-upcoming">
        <SectionHeader
          id="house-upcoming"
          title={t.houses.upcomingTitle}
          action={
            <Link href={routes.auctions(locale, { house: house.slug })} className="f-textbtn">
              {t.houses.allAuctionsOfHouse} <Icon name="arrow" size={16} />
            </Link>
          }
        />
        {upcoming.items.length ? <AuctionGrid auctions={upcoming.items} locale={locale} t={t} /> : <p className="f-empty-line">{t.houses.noUpcoming}</p>}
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
