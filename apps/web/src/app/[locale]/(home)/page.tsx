import Link from "next/link";
import type { LotSummaryDto } from "@find/contracts";
import { Amount, Art, buttonClass, Eyebrow, FilterChips, Icon, SectionHeader } from "@find/ui";
import { AuctionRows, LotGrid, NoResults } from "@/components/catalog";
import { formatMoney } from "@/i18n/format";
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

export default async function HomePage({ params }: { params: LocaleParams }) {
  const { locale, t } = await resolveLocale(params);
  const [upcomingLots, upcomingAuctions, allCategories, content] = await Promise.all([
    api.lots({ when: "upcoming", sort: "catalog", pageSize: 60 }),
    api.auctions({ when: "upcoming", sort: "starts_soon", pageSize: 3 }),
    api.categories(),
    // Phase 04.5 administered content (hero copy, featured auctions/categories); optional.
    api.siteHome(locale).catch(() => null),
  ]);
  const featuredCats = content?.featuredCategorySlugs ?? [];
  const categories = [...allCategories].sort((a, b) => Number(featuredCats.includes(b.slug)) - Number(featuredCats.includes(a.slug)));
  // Nothing upcoming (e.g. a catalogue of historical sales): feature the most recent past sales.
  const pastMode = upcomingLots.total === 0 && upcomingAuctions.total === 0;
  let lots = upcomingLots.items;
  let auctions = content?.featuredAuctions.length ? [...content.featuredAuctions, ...upcomingAuctions.items.filter((a) => !content.featuredAuctions.some((f) => f.slug === a.slug && f.house.slug === a.house.slug))].slice(0, 3) : upcomingAuctions.items;
  if (pastMode) {
    auctions = (await api.auctions({ when: "past", sort: "starts_latest", pageSize: 3 })).items;
    const catalogues = await Promise.all(auctions.map((a) => api.auctionLots(a.house.slug, a.slug, { sort: "catalog", pageSize: 20 })));
    lots = catalogues.flatMap((c) => c?.items ?? []);
  }
  const featured = varied(lots, 6);
  const hero = featured.find((l) => l.primaryImage) ?? null;

  return (
    <>
      <section className="f-hero" aria-labelledby="hero-title">
        <div className="f-hero__copy">
          <Eyebrow>{content?.hero?.eyebrow ?? t.home.eyebrow}</Eyebrow>
          <h1 id="hero-title">{content?.hero?.title ?? t.home.title}</h1>
          <p>{content?.hero?.body ?? t.home.lead}</p>
          <div className="f-hero__actions">
            <Link href={routes.lots(locale)} className={buttonClass()}>
              {t.home.ctaLots} <Icon name="arrow" />
            </Link>
            <Link href={routes.auctions(locale)} className={buttonClass({ variant: "outline" })}>
              {pastMode ? t.home.ctaAuctionsPast : t.home.ctaAuctions}
            </Link>
          </div>
        </div>
        {hero ? (
          <figure className="f-hero__figure">
            <Art image={hero.primaryImage} emptyLabel={t.common.noImage} priority sizes="(max-width: 600px) 100vw, 50vw" />
            <Link className="f-figure-label" href={routes.lot(locale, hero.house.slug, hero.auction.slug, hero.lotNumber)}>
              {hero.category?.name[locale] ?? hero.house.name}
              <br />
              <strong>
                {t.common.lot(hero.lotNumber)} · {t.common.startingPrice} <Amount>{formatMoney(hero.startingPrice, locale)}</Amount>
              </strong>
            </Link>
          </figure>
        ) : null}
      </section>

      <FilterChips
        label={t.a11y.categories}
        linkAs={Link}
        options={[
          { key: "all", href: routes.lots(locale), label: t.common.all, active: true },
          ...categories
            .filter((c) => c.lotCount > 0)
            .map((c) => ({ key: c.slug, href: routes.lots(locale, { category: c.slug }), label: c.name[locale] })),
        ]}
      />

      <section className="f-section" aria-labelledby="featured-title">
        <SectionHeader
          id="featured-title"
          title={pastMode ? t.home.featuredTitlePast : t.home.featuredTitle}
          subtitle={pastMode ? t.home.featuredSubtitlePast : t.home.featuredSubtitle}
          action={
            <Link href={routes.lots(locale)} className="f-textbtn">
              {t.common.viewAll} <Icon name="arrow" />
            </Link>
          }
        />
        {featured.length ? <LotGrid lots={featured} locale={locale} t={t} /> : <NoResults title={t.home.emptyLots} />}
      </section>

      <section className="f-section" aria-labelledby="upcoming-title">
        <SectionHeader
          id="upcoming-title"
          title={pastMode ? t.home.pastTitle : t.home.upcomingTitle}
          subtitle={pastMode ? t.home.pastSubtitle : t.home.upcomingSubtitle}
          action={
            <Link href={routes.auctions(locale)} className="f-textbtn">
              {t.home.allAuctions} <Icon name="arrow" />
            </Link>
          }
        />
        {auctions.length ? <AuctionRows auctions={auctions} locale={locale} t={t} /> : <NoResults title={t.home.emptyAuctions} />}
      </section>
    </>
  );
}
