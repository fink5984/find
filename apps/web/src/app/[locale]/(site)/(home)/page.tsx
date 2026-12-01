import Link from "next/link";
import type { AuctionSummaryDto, LotSummaryDto } from "@find/contracts";
import { FilterChips, Icon, SectionHeader } from "@find/ui";
import { AuctionGrid, AuctionRows, LotGrid } from "@/components/catalog";
import { api } from "@/lib/api";
import { resolveLocale, type LocaleParams } from "@/lib/page";
import { routes } from "@/lib/routes";

/** Interleaves lots from different auctions so the featured row is varied (deterministic). */
function varied(lots: LotSummaryDto[], count: number): LotSummaryDto[] {
  const groups = new Map<string, LotSummaryDto[]>();
  for (const lot of lots) {
    const key = `${lot.house.slug}/${lot.auction.slug}`;
    groups.set(key, [...(groups.get(key) ?? []), lot]);
  }
  const queues = [...groups.values()];
  const out: LotSummaryDto[] = [];
  while (out.length < count && queues.some((q) => q.length)) {
    for (const q of queues) {
      const next = q.shift();
      if (next && out.length < count) out.push(next);
    }
  }
  return out;
}

const isLive = (a: AuctionSummaryDto) => a.phase === "LIVE" || a.phase === "PAUSED";

/**
 * Home (Phase 04.7): a working marketplace, not a marketing page. One short line of intro, the
 * categories, then real sales and lots as early as possible — live now, upcoming, a selection of
 * lots, recently ended sales with results, and the auction houses. Sections without content are
 * omitted (no large empty areas); nothing here is sample data.
 */
export default async function HomePage({ params }: { params: LocaleParams }) {
  const { locale, t } = await resolveLocale(params);
  const [upcomingLots, upcomingAuctions, pastAuctions, allCategories, houses, content] = await Promise.all([
    api.lots({ when: "upcoming", sort: "catalog", pageSize: 60 }),
    api.auctions({ when: "upcoming", sort: "starts_soon", pageSize: 6 }),
    api.auctions({ when: "past", sort: "starts_latest", pageSize: 4 }),
    api.categories(),
    api.houses().catch(() => null),
    // Phase 04.5 administered content (intro copy, featured auctions/categories); optional.
    api.siteHome(locale).catch(() => null),
  ]);
  const featuredCats = content?.featuredCategorySlugs ?? [];
  const categories = [...allCategories].filter((c) => c.lotCount > 0).sort((a, b) => Number(featuredCats.includes(b.slug)) - Number(featuredCats.includes(a.slug)));
  const featuredAuctions = content?.featuredAuctions ?? [];
  const upcoming = [...featuredAuctions, ...upcomingAuctions.items.filter((a) => !featuredAuctions.some((f) => f.slug === a.slug && f.house.slug === a.house.slug))];
  const live = upcoming.filter(isLive);
  const next = upcoming.filter((a) => !isLive(a)).slice(0, 3);

  // Lots: upcoming catalogues first; topped up from the most recent finished catalogues so the
  // selection is never a single stray lot.
  let lots = varied(upcomingLots.items, 8);
  let lotsFromPast = false;
  if (lots.length < 4 && pastAuctions.items.length) {
    const catalogues = await Promise.all(pastAuctions.items.slice(0, 3).map((a) => api.auctionLots(a.house.slug, a.slug, { sort: "catalog", pageSize: 12 }).catch(() => null)));
    lots = [...lots, ...varied(catalogues.flatMap((c) => c?.items ?? []), 8 - lots.length)];
    lotsFromPast = upcomingLots.items.length === 0;
  }

  return (
    <>
      <section className="f-intro" aria-labelledby="home-title">
        <h1 id="home-title">{content?.hero?.title ?? t.home.title}</h1>
        <p>{content?.hero?.body ?? t.home.lead}</p>
      </section>

      {categories.length ? (
        <FilterChips
          label={t.a11y.categories}
          linkAs={Link}
          options={[{ key: "all", href: routes.lots(locale), label: t.common.all, active: true }, ...categories.map((c) => ({ key: c.slug, href: routes.lots(locale, { category: c.slug }), label: c.name[locale] }))]}
        />
      ) : null}

      {live.length ? (
        <section className="f-section" aria-labelledby="live-title">
          <SectionHeader id="live-title" title={t.cat.auction.sections.live} />
          <AuctionGrid auctions={live} locale={locale} t={t} />
        </section>
      ) : null}

      <section className="f-section" aria-labelledby="upcoming-title">
        <SectionHeader
          id="upcoming-title"
          title={t.home.upcomingTitle}
          action={
            <Link href={routes.auctions(locale)} className="f-textbtn">
              {t.home.allAuctions} <Icon name="arrow" size={16} />
            </Link>
          }
        />
        {next.length ? <AuctionGrid auctions={next} locale={locale} t={t} /> : <p className="f-empty-line">{t.home.emptyAuctions}</p>}
      </section>

      {lots.length ? (
        <section className="f-section" aria-labelledby="featured-title">
          <SectionHeader
            id="featured-title"
            title={lotsFromPast ? t.home.featuredTitlePast : t.home.featuredTitle}
            action={
              <Link href={routes.lots(locale)} className="f-textbtn">
                {t.common.viewAll} <Icon name="arrow" size={16} />
              </Link>
            }
          />
          <LotGrid lots={lots} locale={locale} t={t} rail />
        </section>
      ) : null}

      {pastAuctions.items.length ? (
        <section className="f-section" aria-labelledby="past-title">
          <SectionHeader
            id="past-title"
            title={t.home.pastTitle}
            action={
              <Link href={routes.auctions(locale, { when: "past" })} className="f-textbtn">
                {t.home.ctaAuctionsPast} <Icon name="arrow" size={16} />
              </Link>
            }
          />
          <AuctionRows auctions={pastAuctions.items} locale={locale} t={t} />
        </section>
      ) : null}

      {houses?.items.length ? (
        <section className="f-section" aria-labelledby="houses-title">
          <SectionHeader
            id="houses-title"
            title={t.nav.houses}
            action={
              <Link href={routes.houses(locale)} className="f-textbtn">
                {t.common.viewAll} <Icon name="arrow" size={16} />
              </Link>
            }
          />
          <ul className="f-housestrip">
            {houses.items.slice(0, 8).map((h) => (
              <li key={h.slug}>
                <Link href={routes.house(locale, h.slug)}>
                  <span className="f-houserow__logo" aria-hidden="true">
                    {/* eslint-disable-next-line @next/next/no-img-element -- small derivative, pre-sized */}
                    {h.logo ? <img src={h.logo.thumbnailUrl ?? h.logo.url} width={h.logo.width} height={h.logo.height} alt="" loading="lazy" decoding="async" /> : <span>{h.name.trim()[0]}</span>}
                  </span>
                  <span>{h.name}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
