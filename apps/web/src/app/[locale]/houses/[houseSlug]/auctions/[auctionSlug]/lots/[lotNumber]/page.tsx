import type { Metadata } from "next";
import Link from "next/link";
import { Amount, Breadcrumbs, buttonClass, Eyebrow, Icon } from "@find/ui";
import type { LotBiddingSnapshotDto } from "@find/contracts";
import { BidPanel } from "@/components/bidding/BidPanel";
import { AuctionStatusBadge, LotStatusBadge } from "@/components/catalog";
import { Gallery } from "@/components/Gallery";
import { formatDateTime, formatEstimate, formatMoney } from "@/i18n/format";
import { api } from "@/lib/api";
import { resolveLocale, safeDecode } from "@/lib/page";
import { getMe } from "@/lib/session";
import { routes } from "@/lib/routes";

type Params = Promise<{ locale: string; houseSlug: string; auctionSlug: string; lotNumber: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { houseSlug, auctionSlug, lotNumber } = await params;
  const lot = await api.lot(houseSlug, auctionSlug, safeDecode(lotNumber));
  return { title: `${lot.title} — ${lot.auction.title}`, description: lot.description ?? undefined };
}

export default async function LotPage({ params }: { params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug, auctionSlug, lotNumber } = await params;
  const lot = await api.lot(houseSlug, auctionSlug, safeDecode(lotNumber));
  const estimate = formatEstimate(lot.estimateLow, lot.estimateHigh, locale);
  const auctionHref = routes.auction(locale, lot.house.slug, lot.auction.slug);
  const withdrawn = lot.status === "WITHDRAWN";
  const lotLabel = t.common.lot(lot.lotNumber);
  // Package 03: the live bidding panel appears only where the house initialised bidding. Imported
  // historical sales never have engine state, so they keep the static result view (no bid buttons).
  let bidding: LotBiddingSnapshotDto | null = null;
  try {
    const snapshot = await api.lotBidding(lot.house.slug, lot.auction.slug, lot.lotNumber);
    bidding = snapshot.engineEnabled && !lot.soldPrice ? snapshot : null;
  } catch {
    bidding = null; // the static box below explains that bidding is not available
  }
  const signedIn = bidding ? (await getMe().catch(() => null)) !== null : false;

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
      <div className="f-lotdetail">
        <Gallery
          images={lot.images}
          title={lot.title}
          labels={{ enlarge: t.lot.enlarge, close: t.lot.close, noImage: t.common.noImage, imageOf: lot.images.map((_, i) => t.lot.imageOf(i + 1, lot.images.length)) }}
        />

        <section className="f-detail" aria-labelledby="lot-title">
          <Eyebrow>
            {lotLabel} · <Link href={routes.house(locale, lot.house.slug)}>{lot.house.name}</Link>
          </Eyebrow>
          <h1 id="lot-title">{lot.title}</h1>
          <div className="f-detail__badges">
            <LotStatusBadge status={lot.status} t={t} />
            <AuctionStatusBadge status={lot.auction.status} t={t} />
          </div>

          {bidding ? (
            <BidPanel locale={locale} houseSlug={lot.house.slug} auctionSlug={lot.auction.slug} lotNumber={lot.lotNumber} initial={bidding} signedIn={signedIn} />
          ) : (
          <div className="f-bidbox" data-testid="bid-box">
            {lot.soldPrice ? (
              <>
                <div className="f-eyebrow">{t.common.soldPrice}</div>
                <strong className="f-bidbox__amount" data-testid="sold-price">
                  <Amount>{formatMoney(lot.soldPrice, locale)}</Amount>
                </strong>
                <p>
                  {t.common.startingPrice}: <Amount>{formatMoney(lot.startingPrice, locale)}</Amount>
                </p>
              </>
            ) : (
              <>
                <div className="f-eyebrow">{t.common.startingPrice}</div>
                <strong className="f-bidbox__amount" data-testid="starting-price">
                  <Amount>{formatMoney(lot.startingPrice, locale)}</Amount>
                </strong>
              </>
            )}
            {estimate ? (
              <p>
                {t.common.estimate}: <Amount>{estimate}</Amount>
              </p>
            ) : null}
            {/* Bidding is intentionally disabled in package 01 (no bid engine yet). */}
            <button type="button" className={buttonClass({ block: true })} disabled aria-describedby="bid-unavailable" data-testid="bid-button">
              <Icon name="lock" size={17} />
              {t.lot.bidDisabled}
            </button>
            <div className="f-bidbox__notice" id="bid-unavailable" role="note">
              <Icon name="info" size={17} />
              <span>
                <strong>{withdrawn ? t.status.lot.WITHDRAWN : t.lot.bidUnavailableTitle}.</strong> {withdrawn ? t.lot.withdrawnNote : t.lot.bidUnavailableBody}
              </span>
            </div>
            <p className="f-bidbox__hint">{t.lot.premiumNote}</p>
          </div>
          )}

          <dl className="f-facts">
            {lot.category ? (
              <>
                <dt>{t.lot.category}</dt>
                <dd>
                  <Link href={routes.lots(locale, { category: lot.category.slug })}>{lot.category.name[locale]}</Link>
                </dd>
              </>
            ) : null}
            <dt>{t.lot.auction}</dt>
            <dd>
              <Link href={auctionHref}>{lot.auction.title}</Link>
            </dd>
            <dt>{t.lot.when}</dt>
            <dd>
              {formatDateTime(lot.auction.startsAt, lot.auction.timezone, locale)}
            </dd>
          </dl>

          <nav className="f-lotnav" aria-label={t.auction.catalogTitle}>
            {lot.previousLotNumber ? (
              <Link className={buttonClass({ variant: "outline", size: "sm" })} href={routes.lot(locale, lot.house.slug, lot.auction.slug, lot.previousLotNumber)} rel="prev">
                <Icon name="chevron" back size={16} /> {t.lot.previousLot}
              </Link>
            ) : (
              <span />
            )}
            <Link className="f-textbtn" href={auctionHref}>
              {t.lot.backToCatalog}
            </Link>
            {lot.nextLotNumber ? (
              <Link className={buttonClass({ variant: "outline", size: "sm" })} href={routes.lot(locale, lot.house.slug, lot.auction.slug, lot.nextLotNumber)} rel="next">
                {t.lot.nextLot} <Icon name="chevron" size={16} />
              </Link>
            ) : (
              <span />
            )}
          </nav>
        </section>
      </div>

      <section className="f-detailtext" aria-labelledby="about-title">
        <h2 id="about-title">{t.lot.about}</h2>
        <p>{lot.description ?? t.lot.noDescription}</p>
      </section>
    </>
  );
}
