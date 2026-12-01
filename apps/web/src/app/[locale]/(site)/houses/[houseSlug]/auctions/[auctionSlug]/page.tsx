import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";
import { bpsToPercent, PAGINATION, type AuctionDetailDto } from "@find/contracts";
import { ParticipationPanel } from "@/components/account/ParticipationPanel";
import { getMe } from "@/lib/session";
import { Amount, Breadcrumbs } from "@find/ui";
import { AuctionPhaseBanner, isFinished, phaseOf } from "@/components/auction-phase";
import { LotGrid, NoResults, ResultsPagination } from "@/components/catalog";
import { CatalogFilters } from "@/components/CatalogFilters";
import type { Dictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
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

/**
 * Results summary of a finished sale, from the same server-side result filters as the catalogue
 * (never estimated). The sold rate is shown only when every lot has a published result; amounts
 * are not totalled here (results may be incomplete or published without prices).
 */
async function resultSummary(houseSlug: string, auctionSlug: string, total: number) {
  const count = (result: "sold" | "unsold" | "withdrawn") =>
    api
      .auctionLots(houseSlug, auctionSlug, { result, pageSize: 1 })
      .then((p) => p?.total ?? null)
      .catch(() => null);
  const [sold, unsold, withdrawn] = await Promise.all([count("sold"), count("unsold"), count("withdrawn")]);
  if (sold === null || unsold === null || withdrawn === null) return null;
  const offered = total - withdrawn;
  const complete = sold + unsold === offered;
  return { total, sold, unsold, withdrawn, rate: complete && offered > 0 ? Math.round((sold / offered) * 100) : null };
}

function SaleDetails({ auction, locale, t }: { auction: AuctionDetailDto; locale: Locale; t: Dictionary }) {
  const texts = (
    [
      [t.auctionForm.terms, auction.terms],
      [t.auctionForm.shipping, auction.shippingInfo],
      [t.auctionForm.collection, auction.collectionInfo],
      [t.auctionForm.contact, auction.contactInfo],
    ] as const
  ).filter(([, v]) => v);
  return (
    <details className="f-saledetails" data-testid="sale-details">
      <summary>{t.cat.auction.details}</summary>
      <div className="f-saledetails__body">
        <dl className="f-facts">
          <dt>{t.auction.startsAt}</dt>
          <dd>{formatDateTime(auction.startsAt, auction.timezone, locale)}</dd>
          {auction.endsAt ? (
            <>
              <dt>{t.auction.endsAt}</dt>
              <dd>{formatDateTime(auction.endsAt, auction.timezone, locale)}</dd>
            </>
          ) : null}
          {auction.previewStartsAt ? (
            <>
              <dt>{t.auctionForm.previewStartsAt}</dt>
              <dd>{formatDateTime(auction.previewStartsAt, auction.timezone, locale)}</dd>
            </>
          ) : null}
          {auction.location ? (
            <>
              <dt>{t.auction.location}</dt>
              <dd>{auction.location}</dd>
            </>
          ) : null}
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
        </dl>
        <p className="f-meta">{t.auction.timezoneNote(auction.timezone)}</p>
        {texts.length ? (
          <dl className="f-saledetails__texts">
            {texts.map(([k, v]) => (
              <Fragment key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </Fragment>
            ))}
          </dl>
        ) : null}
      </div>
    </details>
  );
}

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
  const [live, summary] = await Promise.all([
    auction.format === "LIVE" && (phase === "LIVE" || phase === "PAUSED") ? api.liveRoom(houseSlug, auctionSlug).catch(() => null) : null,
    finished && phase !== "CANCELLED" ? resultSummary(houseSlug, auctionSlug, auction.lotCount) : null,
  ]);
  const A = t.cat.auction;
  const house = auction.house;

  return (
    <>
      <Breadcrumbs
        label={t.a11y.breadcrumbs}
        linkAs={Link}
        items={[
          { label: t.nav.home, href: routes.home(locale) },
          { label: house.name, href: routes.house(locale, house.slug) },
          { label: auction.title },
        ]}
      />
      <header className="f-salehead" aria-labelledby="auction-title">
        <Link className="f-salehead__house" href={routes.house(locale, house.slug)}>
          {/* eslint-disable-next-line @next/next/no-img-element -- house logo derivative, pre-sized */}
          {house.logo ? <img src={house.logo.url} width={house.logo.width} height={house.logo.height} alt="" loading="lazy" decoding="async" /> : null}
          <span dir="auto">{house.name}</span>
        </Link>
        <h1 id="auction-title" dir="auto">
          {auction.title}
        </h1>
        {auction.subtitle ? <p className="f-salehead__subtitle" dir="auto">{auction.subtitle}</p> : null}
        <ul className="f-salehead__facts">
          {auction.auctionNumber ? <li>{A.saleNumber(auction.auctionNumber)}</li> : null}
          <li>{formatDateTime(auction.startsAt, auction.timezone, locale)}</li>
          {auction.location ? <li dir="auto">{auction.location}</li> : null}
          <li>{t.common.lotsCount(auction.lotCount)}</li>
          <li>{t.status.format[auction.format]}</li>
        </ul>
        {auction.description ? <p className="f-salehead__desc" dir="auto">{auction.description}</p> : null}
      </header>

      <AuctionPhaseBanner auction={auction} locale={locale} t={t} signedIn={Boolean(me)} currentLot={live?.currentLot?.lotNumber ?? null} />

      {summary ? (
        <dl className="f-salesum" aria-label={A.summary} data-testid="sale-summary">
          <div>
            <dt>{A.sumLots}</dt>
            <dd>
              <Amount>{summary.total}</Amount>
            </dd>
          </div>
          <div>
            <dt>{A.sumSold}</dt>
            <dd>
              <Amount>{summary.sold}</Amount>
            </dd>
          </div>
          <div>
            <dt>{A.sumUnsold}</dt>
            <dd>
              <Amount>{summary.unsold}</Amount>
            </dd>
          </div>
          {summary.withdrawn ? (
            <div>
              <dt>{A.sumWithdrawn}</dt>
              <dd>
                <Amount>{summary.withdrawn}</Amount>
              </dd>
            </div>
          ) : null}
          {summary.rate !== null ? (
            <div>
              <dt>{A.sumRate}</dt>
              <dd>
                <Amount>{summary.rate}%</Amount>
              </dd>
            </div>
          ) : null}
        </dl>
      ) : null}

      <div className="f-saleaside">
        {/* Finished, cancelled and historical sales: no registration and no participation messages. */}
        {finished ? null : (
          <ParticipationPanel
            locale={locale}
            houseSlug={house.slug}
            auctionSlug={auction.slug}
            signedIn={Boolean(me)}
            emailVerified={Boolean(me?.emailVerified)}
            registrationRequired={auction.registrationRequired ?? true}
            closed={!(auction.registrationOpen ?? true)}
          />
        )}
        <SaleDetails auction={auction} locale={locale} t={t} />
      </div>

      <section className="f-section f-section--catalog" aria-labelledby="catalog-title">
        <h2 id="catalog-title" className="f-section__title">
          {finished ? `${A.catalogue} · ${A.results}` : t.auction.catalogTitle}
        </h2>
        <CatalogFilters action={base} state={state} categories={categories.filter((c) => c.lotCount > 0)} finished={finished} total={lots.total} view={view} locale={locale} t={t} />
        {lots.items.length ? <LotGrid lots={lots.items} locale={locale} t={t} showAuctionDate={false} view={view} /> : <NoResults title={t.auction.emptyTitle} clearHref={base} clearLabel={t.cat.filters.clear} />}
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
