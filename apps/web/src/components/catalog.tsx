/**
 * Server components that map API DTOs onto design-system components.
 * All copy comes from the dictionary; all formatting from i18n/format.
 */
import Link from "next/link";
import type { CSSProperties } from "react";
import type { AuctionPhase, AuctionSummaryDto, LotStatus, LotSummaryDto, PublicAuctionStatus } from "@find/contracts";
import { AuctionCard, AuctionRow, Badge, EmptyState, LotCard, Pagination, type BadgeTone } from "@find/ui";
import type { Dictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { formatDate, formatShortDateTime } from "@/i18n/format";
import { routes } from "@/lib/routes";
import { FavoriteButton } from "./favorites";
import { LotPrice, resultOf } from "./lot-price";

const AUCTION_TONE: Record<PublicAuctionStatus, BadgeTone> = { PUBLISHED: "brand", PRE_BIDDING: "brand", OPEN: "live", PAUSED: "neutral", CLOSED: "neutral", CANCELLED: "negative" };
const PHASE_TONE: Record<AuctionPhase, BadgeTone> = { UPCOMING: "brand", PRE_BIDDING: "brand", LIVE: "live", PAUSED: "neutral", ENDED: "neutral", CANCELLED: "negative", HISTORICAL: "neutral" };
const LOT_TONE: Partial<Record<LotStatus, BadgeTone>> = { PAUSED: "neutral", CLOSING: "live" };

/** Auction status badge: the Phase 04.6 phase when the API provides it, else the legacy status. */
export function AuctionStatusBadge({ status, phase, t }: { status: PublicAuctionStatus; phase?: AuctionPhase; t: Dictionary }) {
  if (phase) return <Badge tone={PHASE_TONE[phase]}>{t.cat.phase[phase]}</Badge>;
  return <Badge tone={AUCTION_TONE[status]}>{t.status.auction[status]}</Badge>;
}

/** Badge only for in-progress states; final results are shown prominently in the price area. */
export function LotStatusBadge({ status, t }: { status: LotStatus; t: Dictionary }) {
  const tone = LOT_TONE[status];
  return tone ? <Badge tone={tone}>{t.status.lot[status]}</Badge> : null;
}

export type LotView = "grid" | "list";

/**
 * Frame ratio for a grid of lot cards: the median width/height of its photographs, clamped
 * between 4:5 and 2:1. A catalogue of wide house collages gets wide frames, a catalogue of book
 * covers gets tall ones, and every card in a row stays aligned without large empty bands.
 */
export function gridRatio(lots: Pick<LotSummaryDto, "primaryImage">[]): number {
  const ratios = lots
    .map((l) => (l.primaryImage?.width && l.primaryImage.height ? l.primaryImage.width / l.primaryImage.height : null))
    .filter((r): r is number => r !== null)
    .sort((a, b) => a - b);
  if (!ratios.length) return 4 / 3;
  const mid = Math.floor(ratios.length / 2);
  const median = ratios.length % 2 ? ratios[mid]! : (ratios[mid - 1]! + ratios[mid]!) / 2;
  return Math.min(2, Math.max(0.8, median));
}

export function LotGrid({
  lots,
  locale,
  t,
  headingLevel = "h3",
  showAuctionDate = true,
  view = "grid",
  favorites = true,
  rail = false,
}: {
  /** Home-page selection: four columns on desktop, a horizontal rail on phones. */
  rail?: boolean;
  lots: LotSummaryDto[];
  locale: Locale;
  t: Dictionary;
  headingLevel?: "h2" | "h3";
  showAuctionDate?: boolean;
  view?: LotView;
  favorites?: boolean;
}) {
  const list = view === "list";
  return (
    <ul className={list ? "f-lots f-lots--list" : rail ? "f-lots f-lots--rail" : "f-lots"} data-testid="lot-grid" data-view={view} style={{ "--f-lot-ratio": gridRatio(lots).toFixed(3) } as CSSProperties}>
      {lots.map((lot, i) => {
        const live = !resultOf(lot) && (lot.auction.phase === "LIVE" || (!lot.auction.phase && lot.auction.status === "OPEN"));
        const badge = LOT_TONE[lot.status] ? <LotStatusBadge status={lot.status} t={t} /> : live ? <AuctionStatusBadge status="OPEN" phase="LIVE" t={t} /> : null;
        return (
          <li key={`${lot.house.slug}/${lot.auction.slug}/${lot.lotNumber}`} data-testid="lot-card" data-result={resultOf(lot)?.state ?? "NONE"}>
            <LotCard
              href={routes.lot(locale, lot.house.slug, lot.auction.slug, lot.lotNumber)}
              title={lot.title}
              image={lot.primaryImage}
              lotLabel={t.common.lot(lot.lotNumber)}
              kicker={lot.category ? lot.category.name[locale] : undefined}
              kickerEnd={showAuctionDate ? formatDate(lot.auction.startsAt, lot.auction.timezone, locale) : undefined}
              badge={badge}
              sizes={list ? "(max-width: 600px) 96px, 140px" : undefined}
              priority={i < 2 && !list}
              outcome={<LotPrice lot={lot} locale={locale} t={t} variant={list ? "list" : "card"} />}
              favorite={favorites ? <FavoriteButton lot={{ houseSlug: lot.house.slug, auctionSlug: lot.auction.slug, lotNumber: lot.lotNumber }} locale={locale} /> : undefined}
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
        <li key={`${a.house.slug}/${a.slug}`} data-phase={a.phase ?? a.status}>
          <AuctionCard
            href={routes.auction(locale, a.house.slug, a.slug)}
            title={a.title}
            houseName={a.house.name}
            houseLogo={a.house.logo}
            image={a.coverImage}
            when={auctionWhen(a, locale)}
            meta={[t.status.format[a.format], t.common.lotsCount(a.lotCount)]}
            badge={<AuctionStatusBadge status={a.status} phase={a.phase} t={t} />}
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
        <li key={`${a.house.slug}/${a.slug}`} data-phase={a.phase ?? a.status}>
          <AuctionRow
            href={routes.auction(locale, a.house.slug, a.slug)}
            title={a.title}
            houseName={a.house.name}
            image={a.coverImage}
            when={a.phase ? `${t.cat.phase[a.phase]} ֲ· ${auctionWhen(a, locale)}` : auctionWhen(a, locale)}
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
