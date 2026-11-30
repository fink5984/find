/**
 * Server components that map API DTOs onto design-system components.
 * All copy comes from the dictionary; all formatting from i18n/format.
 */
import Link from "next/link";
import type { AuctionSummaryDto, LotStatus, LotSummaryDto, PublicAuctionStatus } from "@find/contracts";
import { Amount, AuctionCard, AuctionRow, Badge, EmptyState, LotCard, Pagination, type BadgeTone } from "@find/ui";
import type { Dictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { formatDate, formatEstimate, formatMoney, formatShortDateTime } from "@/i18n/format";
import { routes } from "@/lib/routes";

const AUCTION_TONE: Record<PublicAuctionStatus, BadgeTone> = { PUBLISHED: "brand", PRE_BIDDING: "brand", OPEN: "live", PAUSED: "neutral", CLOSED: "neutral", CANCELLED: "negative" };
const LOT_TONE: Partial<Record<LotStatus, BadgeTone>> = { SOLD: "positive", UNSOLD: "neutral", WITHDRAWN: "negative", PAUSED: "neutral", CLOSING: "live", CANCELLED: "negative" };

export function AuctionStatusBadge({ status, t }: { status: PublicAuctionStatus; t: Dictionary }) {
  return <Badge tone={AUCTION_TONE[status]}>{t.status.auction[status]}</Badge>;
}

/** Only statuses that tell the visitor something beyond the auction state get a badge. */
export function LotStatusBadge({ status, t }: { status: LotStatus; t: Dictionary }) {
  const tone = LOT_TONE[status];
  return tone ? <Badge tone={tone}>{t.status.lot[status]}</Badge> : null;
}

export function LotGrid({ lots, locale, t, headingLevel = "h3", showAuctionDate = true }: { lots: LotSummaryDto[]; locale: Locale; t: Dictionary; headingLevel?: "h2" | "h3"; showAuctionDate?: boolean }) {
  return (
    <ul className="f-lots" data-testid="lot-grid">
      {lots.map((lot) => {
        const estimate = formatEstimate(lot.estimateLow, lot.estimateHigh, locale);
        const badge = LOT_TONE[lot.status] ? (
          <LotStatusBadge status={lot.status} t={t} />
        ) : lot.auction.status === "OPEN" ? (
          <AuctionStatusBadge status="OPEN" t={t} />
        ) : null;
        return (
          <li key={`${lot.house.slug}/${lot.auction.slug}/${lot.lotNumber}`}>
            <LotCard
              href={routes.lot(locale, lot.house.slug, lot.auction.slug, lot.lotNumber)}
              title={lot.title}
              image={lot.primaryImage}
              kicker={
                <>
                  {lot.category ? `${lot.category.name[locale]} · ` : ""}
                  {t.common.lot(lot.lotNumber)}
                </>
              }
              kickerEnd={showAuctionDate ? formatDate(lot.auction.startsAt, lot.auction.timezone, locale) : undefined}
              badge={badge}
              priceLabel={lot.soldPrice ? t.common.soldPrice : t.common.startingPrice}
              price={<Amount>{formatMoney(lot.soldPrice ?? lot.startingPrice, locale)}</Amount>}
              priceNote={estimate ? <>{t.common.estimate}: <Amount>{estimate}</Amount></> : undefined}
              emptyImageLabel={t.common.noImage}
              linkAs={Link}
              headingLevel={headingLevel}
            />
          </li>
        );
      })}
    </ul>
  );
}

function auctionWhen(a: AuctionSummaryDto, locale: Locale): string {
  return formatShortDateTime(a.startsAt, a.timezone, locale);
}

export function AuctionGrid({ auctions, locale, t }: { auctions: AuctionSummaryDto[]; locale: Locale; t: Dictionary }) {
  return (
    <ul className="f-auctions" data-testid="auction-grid">
      {auctions.map((a) => (
        <li key={`${a.house.slug}/${a.slug}`}>
          <AuctionCard
            href={routes.auction(locale, a.house.slug, a.slug)}
            title={a.title}
            houseName={a.house.name}
            houseLogo={a.house.logo}
            image={a.coverImage}
            when={auctionWhen(a, locale)}
            meta={[t.status.format[a.format], t.common.lotsCount(a.lotCount)]}
            badge={<AuctionStatusBadge status={a.status} t={t} />}
            emptyImageLabel={t.common.noImage}
            linkAs={Link}
          />
        </li>
      ))}
    </ul>
  );
}

export function AuctionRows({ auctions, locale, t }: { auctions: AuctionSummaryDto[]; locale: Locale; t: Dictionary }) {
  return (
    <ul className="f-auctionline">
      {auctions.map((a) => (
        <li key={`${a.house.slug}/${a.slug}`}>
          <AuctionRow
            href={routes.auction(locale, a.house.slug, a.slug)}
            title={a.title}
            houseName={a.house.name}
            image={a.coverImage}
            when={auctionWhen(a, locale)}
            meta={[t.common.lotsCount(a.lotCount)]}
            emptyImageLabel={t.common.noImage}
            linkAs={Link}
          />
        </li>
      ))}
    </ul>
  );
}

export function ResultsPagination({
  page,
  pageSize,
  total,
  totalPages,
  hrefForPage,
  t,
}: {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hrefForPage: (p: number) => string;
  t: Dictionary;
}) {
  if (total === 0) return null;
  const from = Math.min((page - 1) * pageSize + 1, total);
  const to = Math.min(page * pageSize, total);
  return (
    <Pagination
      page={page}
      totalPages={totalPages}
      hrefForPage={hrefForPage}
      labels={{ nav: t.common.pagination, previous: t.common.previous, next: t.common.next, page: t.common.page }}
      summary={page <= totalPages ? t.common.pageSummary(from, to, total) : undefined}
      linkAs={Link}
    />
  );
}

export function NoResults({ title, body, clearHref, clearLabel }: { title: string; body?: string; clearHref?: string; clearLabel?: string }) {
  return (
    <EmptyState
      title={title}
      actions={
        clearHref && clearLabel ? (
          <Link href={clearHref} className="f-btn f-btn--outline">
            {clearLabel}
          </Link>
        ) : undefined
      }
    >
      {body}
    </EmptyState>
  );
}
