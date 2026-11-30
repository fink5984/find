import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";
import { bpsToPercent, PAGINATION } from "@find/contracts";
import { ParticipationPanel } from "@/components/account/ParticipationPanel";
import { getMe } from "@/lib/session";
import { Amount, Badge, Breadcrumbs, Eyebrow, SectionHeader } from "@find/ui";
import { AuctionPhaseBanner, isFinished, phaseOf } from "@/components/auction-phase";
import { AuctionStatusBadge, LotGrid, NoResults, ResultsPagination } from "@/components/catalog";
import { CatalogFilters } from "@/components/CatalogFilters";
import { currencyName, formatDateTime } from "@/i18n/format";
import { api } from "@/lib/api";
import { resolveLocale, type SearchParamsPromise } from "@/lib/page";
import { routes } from "@/lib/routes";
import { catalogQuery, parseCatalog } from "@/lib/search-params";
import { lotView } from "@/lib/view-pref";

type Params = Promise<{ locale: string; houseSlug: string; auctionSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { houseSlug, auctionSlug } = await params;
  const auction = await api.auction(houseSlug, auctionSlug);
  return { title: `${auction.title} — ${auction.house.name}`, description: auction.description ?? undefined };
}

const PAGE_SIZE = PAGINATION.defaultPageSize;

export default async function AuctionPage({ params, searchParams }: { params: Params; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug, auctionSlug } = await params;
  const state = parseCatalog(await searchParams);
  const [auction, lots, me, categories, view] = await Promise.all([
    api.auction(houseSlug, auctionSlug),
    api.auctionLots(houseSlug, auctionSlug, { ...state, pageSize: PAGE_SIZE }),
    getMe().catch(() => null),
    api.categories().catch(() => []),
    lotView(),
  ]);
  const base = `/${locale}/houses/${encodeURIComponent(houseSlug)}/auctions/${encodeURIComponent(auctionSlug)}`;
  const phase = phaseOf(auction);
  const finished = isFinished(phase);
  const live = auction.format === "LIVE" && (phase === "LIVE" || phase === "PAUSED") ? await api.liveRoom(houseSlug, auctionSlug).catch(() => null) : null;

  return (
    <>
      <Breadcrumbs
        label={t.a11y.breadcrumbs}
        linkAs={Link}
        items={[
          { label: t.nav.home, href: routes.home(locale) },
          { label: auction.house.name, href: routes.house(locale, auction.house.slug) },
          { label: auction.title },
        ]}
      />
      <section className="f-auction-head" aria-labelledby="auction-title">
        <div>
          <Eyebrow>
            <Link href={routes.house(locale, auction.house.slug)}>{auction.house.name}</Link>
          </Eyebrow>
          <h1 id="auction-title">{auction.title}</h1>
          <div className="f-auction-head__badges">
            <AuctionStatusBadge status={auction.status} phase={phase} t={t} />
            <Badge tone="neutral">{t.status.format[auction.format]}</Badge>
          </div>
          {auction.description ? <p>{auction.description}</p> : null}
        </div>
        <div>
          <dl className="f-facts">
            <dt>{t.auction.startsAt}</dt>
            <dd>
              {formatDateTime(auction.startsAt, auction.timezone, locale)}
            </dd>
            {auction.endsAt ? (
              <>
                <dt>{t.auction.endsAt}</dt>
                <dd>
                  {formatDateTime(auction.endsAt, auction.timezone, locale)}
                </dd>
              </>
            ) : null}
            {auction.location ? (
              <>
                <dt>{t.auction.location}</dt>
                <dd>{auction.location}</dd>
              </>
            ) : null}
            <dt>{t.auction.lots}</dt>
            <dd>
              <Amount>{auction.lotCount}</Amount>
            </dd>
            <dt>{t.auction.currency}</dt>
            <dd>
              {currencyName(auction.currency, locale)} (<bdi>{auction.currency}</bdi>)
            </dd>
            {auction.buyerPremiumBps ? (
              <>
                <dt>{t.auctionForm.premium.replace(" (%)", "")}</dt>
                <dd>
                  <bdi>{bpsToPercent(auction.buyerPremiumBps)}%</bdi>
                </dd>
              </>
            ) : null}
            {auction.taxRateBps ? (
              <>
                <dt>{t.auctionForm.tax.replace(" (%)", "")}</dt>
                <dd>
                  <bdi>{bpsToPercent(auction.taxRateBps)}%</bdi> · {t.auctionForm.taxBases[auction.taxBase ?? "PREMIUM"]}
                </dd>
              </>
            ) : null}
            {auction.previewStartsAt ? (
              <>
                <dt>{t.auctionForm.previewStartsAt}</dt>
                <dd>{formatDateTime(auction.previewStartsAt, auction.timezone, locale)}</dd>
              </>
            ) : null}
          </dl>
          <p className="f-auction-head__tz">{t.auction.timezoneNote(auction.timezone)}</p>
        </div>
      </section>

      <AuctionPhaseBanner auction={auction} locale={locale} t={t} signedIn={Boolean(me)} currentLot={live?.currentLot?.lotNumber ?? null} />

      <div className="f-split" style={{ marginBlockEnd: 24 }}>
        {/* Finished, cancelled and historical sales: no registration and no participation messages. */}
        {finished ? null : (
          <ParticipationPanel
            locale={locale}
            houseSlug={auction.house.slug}
            auctionSlug={auction.slug}
            signedIn={Boolean(me)}
            emailVerified={Boolean(me?.emailVerified)}
            registrationRequired={auction.registrationRequired ?? true}
            closed={!(auction.registrationOpen ?? true)}
          />
        )}
        {auction.terms || auction.shippingInfo || auction.collectionInfo || auction.contactInfo ? (
          <section className="f-panel" aria-labelledby="terms-title">
            <div className="f-panel__head">
              <h2 id="terms-title">{t.auctionForm.texts}</h2>
            </div>
            <dl className="f-kv">
              {(
                [
                  [t.auctionForm.terms, auction.terms],
                  [t.auctionForm.shipping, auction.shippingInfo],
                  [t.auctionForm.collection, auction.collectionInfo],
                  [t.auctionForm.contact, auction.contactInfo],
                ] as const
              )
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <Fragment key={k}>
                    <dt>{k}</dt>
                    <dd style={{ whiteSpace: "pre-line" }}>{v}</dd>
                  </Fragment>
                ))}
            </dl>
          </section>
        ) : null}
      </div>

      <section className="f-section" aria-labelledby="catalog-title">
        <SectionHeader id="catalog-title" title={finished ? `${t.auction.catalogTitle} · ${t.cat.auction.results}` : t.auction.catalogTitle} subtitle={t.common.lotsCount(auction.lotCount)} />
        <CatalogFilters action={base} state={state} categories={categories.filter((c) => c.lotCount > 0)} finished={finished} total={lots.total} view={view} locale={locale} t={t} />
        {lots.items.length ? (
          <LotGrid lots={lots.items} locale={locale} t={t} showAuctionDate={false} view={view} />
        ) : (
          <NoResults title={t.auction.emptyTitle} clearHref={base} clearLabel={t.cat.filters.clear} />
        )}
        <ResultsPagination
          page={state.page}
          pageSize={PAGE_SIZE}
          total={lots.total}
          totalPages={lots.totalPages}
          hrefForPage={(p) => routes.auction(locale, houseSlug, auctionSlug, catalogQuery(state, { page: p }))}
          t={t}
        />
      </section>
    </>
  );
}
