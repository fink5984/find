import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";
import { bpsToPercent, type LotBiddingSnapshotDto } from "@find/contracts";
import { Breadcrumbs, buttonClass, Eyebrow, Icon, SectionHeader } from "@find/ui";
import { BidPanel } from "@/components/bidding/BidPanel";
import { isFinished, phaseOf } from "@/components/auction-phase";
import { AuctionStatusBadge, LotGrid, LotStatusBadge } from "@/components/catalog";
import { FavoriteButton } from "@/components/favorites";
import { Gallery } from "@/components/Gallery";
import { BackToCatalog, CostEstimator, InquiryButton, ShareButton } from "@/components/LotActions";
import { LotPrice, resultOf } from "@/components/lot-price";
import { currencyName, formatDateTime } from "@/i18n/format";
import { api } from "@/lib/api";
import { resolveLocale, safeDecode } from "@/lib/page";
import { getMe } from "@/lib/session";
import { routes } from "@/lib/routes";

type Params = Promise<{ locale: string; houseSlug: string; auctionSlug: string; lotNumber: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { houseSlug, auctionSlug, lotNumber } = await params;
  const lot = await api.lot(houseSlug, auctionSlug, safeDecode(lotNumber));
  return { title: `${lot.title} — ${lot.auction.title}`, description: lot.description?.slice(0, 300) ?? undefined, openGraph: { images: lot.images[0] ? [{ url: lot.images[0].url }] : undefined } };
}

/**
 * Lot page (Phase 04.6): gallery with full-screen viewer, prev/next and back-to-catalogue (keeps
 * filters), favourite, share, question to the house, a state-aware price/result, bidding only while
 * the engine accepts bids, estimated cost (hammer + premium + defined tax), sale terms, and more
 * lots from the same auction / category.
 */
export default async function LotPage({ params }: { params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug, auctionSlug, lotNumber } = await params;
  const lot = await api.lot(houseSlug, auctionSlug, safeDecode(lotNumber));
  const [auction, me, siblings, related] = await Promise.all([
    api.auction(lot.house.slug, lot.auction.slug),
    getMe().catch(() => null),
    api.auctionLots(lot.house.slug, lot.auction.slug, { pageSize: 9 }).catch(() => null),
    lot.category ? api.lots({ category: lot.category.slug, when: "upcoming", pageSize: 5 }).catch(() => null) : Promise.resolve(null),
  ]);
  const phase = phaseOf(auction);
  const finished = isFinished(phase);
  const result = resultOf(lot);
  const auctionHref = routes.auction(locale, lot.house.slug, lot.auction.slug);
  const lotLabel = t.common.lot(lot.lotNumber);
  // Bidding panel only while the engine accepts bids for this lot; never for results or history.
  let bidding: LotBiddingSnapshotDto | null = null;
  if (!finished && !result) {
    try {
      const snapshot = await api.lotBidding(lot.house.slug, lot.auction.slug, lot.lotNumber);
      bidding = snapshot.engineEnabled ? snapshot : null;
    } catch {
      bidding = null;
    }
  }
  const ref = { houseSlug: lot.house.slug, auctionSlug: lot.auction.slug, lotNumber: lot.lotNumber };
  const more = siblings?.items.filter((l) => l.lotNumber !== lot.lotNumber).slice(0, 8) ?? [];
  const alsoLike = related?.items.filter((l) => !(l.lotNumber === lot.lotNumber && l.auction.slug === lot.auction.slug)).slice(0, 4) ?? [];
  const L = t.cat.lot;

  return (
    <>
      <Breadcrumbs
        label={t.a11y.breadcrumbs}
        linkAs={Link}
        items={[
          { label: t.nav.home, href: routes.home(locale) },
          { label: lot.house.name, href: routes.house(locale, lot.house.slug) },
          { label: lot.auction.title, href: auctionHref },
          { label: lotLabel },
        ]}
      />
      <nav className="f-lotnav" aria-label={t.auction.catalogTitle}>
        <BackToCatalog href={auctionHref} label={L.backToCatalog} />
        <div className="f-lotnav__steps">
          {lot.previousLotNumber ? (
            <Link className={buttonClass({ variant: "outline", size: "sm" })} href={routes.lot(locale, lot.house.slug, lot.auction.slug, lot.previousLotNumber)} rel="prev" data-testid="prev-lot">
              <Icon name="chevron" back size={16} /> {L.previous}
            </Link>
          ) : null}
          {lot.nextLotNumber ? (
            <Link className={buttonClass({ variant: "outline", size: "sm" })} href={routes.lot(locale, lot.house.slug, lot.auction.slug, lot.nextLotNumber)} rel="next" data-testid="next-lot">
              {L.next} <Icon name="chevron" size={16} />
            </Link>
          ) : null}
        </div>
      </nav>
      <div className="f-lotdetail">
        <Gallery
          images={lot.images}
          title={lot.title}
          labels={{ enlarge: L.fullscreen, close: L.closeViewer, noImage: t.common.noImage, imageOf: lot.images.map((_, i) => L.imageOf(i + 1, lot.images.length)), prev: L.prevImage, next: L.nextImage, zoomIn: L.zoomIn, zoomOut: L.zoomOut }}
        />

        <section className="f-detail" aria-labelledby="lot-title">
          <Eyebrow>
            <bdi className="f-lotno">{lotLabel}</bdi> · <Link href={routes.house(locale, lot.house.slug)}>{lot.house.name}</Link>
          </Eyebrow>
          <h1 id="lot-title">{lot.title}</h1>
          {lot.subtitle ? <p className="f-meta">{lot.subtitle}</p> : null}
          <div className="f-detail__badges">
            <LotStatusBadge status={lot.status} t={t} />
            <AuctionStatusBadge status={lot.auction.status} phase={phase} t={t} />
          </div>

          <div className="f-lotactions">
            <FavoriteButton lot={ref} locale={locale} inline />
            <ShareButton locale={locale} title={lot.title} />
            {finished ? null : <InquiryButton locale={locale} houseSlug={lot.house.slug} auctionSlug={lot.auction.slug} lotNumber={lot.lotNumber} signedIn={!!me} />}
          </div>

          {bidding ? (
            <BidPanel locale={locale} houseSlug={lot.house.slug} auctionSlug={lot.auction.slug} lotNumber={lot.lotNumber} initial={bidding} signedIn={!!me} />
          ) : (
            <div className="f-bidbox" data-testid="bid-box" data-result={result?.state ?? "NONE"}>
              <LotPrice lot={lot} locale={locale} t={t} size="lg" />
              {/* No participation or bid controls once a sale is finished (also enforced by the API). */}
              {/* Bidding not opened yet by the house: a disabled, explained control. Finished sales show none. */}
              {finished || result ? null : (
                <>
                  <button type="button" className={buttonClass({ block: true })} disabled aria-describedby="bid-unavailable" data-testid="bid-button">
                    <Icon name="lock" size={17} />
                    {t.lot.bidDisabled}
                  </button>
                  <p className="f-bidbox__hint" id="bid-unavailable">
                    <Icon name="info" size={15} /> <strong>{t.lot.bidUnavailableTitle}.</strong> {t.lot.bidUnavailableBody}
                  </p>
                </>
              )}
            </div>
          )}

          {!finished && !result && auction.buyerPremiumBps ? (
            <CostEstimator
              locale={locale}
              currency={auction.currency}
              premiumBps={auction.buyerPremiumBps}
              taxRateBps={auction.taxRateBps ?? null}
              taxBase={auction.taxBase ?? null}
              initialMinor={(lot.currentBid ?? lot.startingPrice).amountMinor}
            />
          ) : null}

          <dl className="f-facts">
            {lot.category ? (
              <>
                <dt>{t.lot.category}</dt>
                <dd>
                  <Link href={routes.lots(locale, { category: lot.category.slug })}>{lot.category.name[locale]}</Link>
                </dd>
              </>
            ) : null}
            <dt>{L.house}</dt>
            <dd>
              <Link href={routes.house(locale, lot.house.slug)}>{lot.house.name}</Link>
            </dd>
            <dt>{L.auction}</dt>
            <dd>
              <Link href={auctionHref}>{lot.auction.title}</Link>
            </dd>
            <dt>{t.lot.when}</dt>
            <dd>{formatDateTime(lot.auction.startsAt, lot.auction.timezone, locale)}</dd>
            <dt>{L.currency}</dt>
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
          </dl>
        </section>
      </div>

      <section className="f-detailtext" aria-labelledby="about-title">
        <h2 id="about-title">{t.lot.about}</h2>
        <p style={{ whiteSpace: "pre-line" }}>{lot.description ?? t.lot.noDescription}</p>
        {lot.conditionReport ? (
          <>
            <h3>{t.catalog.condition}</h3>
            <p style={{ whiteSpace: "pre-line" }}>{lot.conditionReport}</p>
          </>
        ) : null}
        {lot.provenance ? (
          <>
            <h3>{t.catalog.provenance}</h3>
            <p style={{ whiteSpace: "pre-line" }}>{lot.provenance}</p>
          </>
        ) : null}
        {auction.terms || auction.shippingInfo || auction.collectionInfo ? (
          <>
            <h3>{L.terms}</h3>
            <dl className="f-kv">
              {(
                [
                  [t.auctionForm.terms, auction.terms],
                  [t.auctionForm.shipping, auction.shippingInfo],
                  [t.auctionForm.collection, auction.collectionInfo],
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
          </>
        ) : null}
      </section>

      {more.length ? (
        <section className="f-section" aria-labelledby="more-title">
          <SectionHeader id="more-title" title={L.moreFromAuction} action={<Link href={auctionHref}>{t.lot.backToCatalog}</Link>} />
          <LotGrid lots={more} locale={locale} t={t} showAuctionDate={false} />
        </section>
      ) : null}
      {alsoLike.length ? (
        <section className="f-section" aria-labelledby="related-title">
          <SectionHeader id="related-title" title={L.related} />
          <LotGrid lots={alsoLike} locale={locale} t={t} />
        </section>
      ) : null}
    </>
  );
}
