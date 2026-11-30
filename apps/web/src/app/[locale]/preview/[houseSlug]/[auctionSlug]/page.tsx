import type { Metadata } from "next";
import type { AuctionDetailDto, AuctionPublicationStatus, LotDetailDto } from "@find/contracts";
import { Badge, Eyebrow, Notice, SectionHeader } from "@find/ui";
import { AuctionStatusBadge, LotGrid } from "@/components/catalog";
import { formatDateTime } from "@/i18n/format";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

type Params = Promise<{ locale: string; houseSlug: string; auctionSlug: string }>;

export const metadata: Metadata = { robots: { index: false, follow: false } };

/**
 * Private draft preview (members only — the API enforces catalog.view). Rendered with the same
 * public components and the PUBLIC contract, so confidential fields cannot appear.
 */
export default async function PrivatePreviewPage({ params }: { params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug, auctionSlug } = await params;
  const data = await authedGetOrNotFound<{ auction: AuctionDetailDto; lots: LotDetailDto[]; publicationStatus: AuctionPublicationStatus }>(
    `/manage/houses/${encodeURIComponent(houseSlug)}/auctions/${encodeURIComponent(auctionSlug)}/preview`,
  );
  const a = data.auction;
  return (
    <div data-testid="private-preview">
      <Notice tone="warning">
        {t.preview.banner} · {t.pubStatus[data.publicationStatus]}
      </Notice>
      <section className="f-auction-head" style={{ marginBlockStart: 20 }}>
        <div>
          <Eyebrow>{a.house.name}</Eyebrow>
          <h1>{a.title}</h1>
          <div className="f-auction-head__badges">
            <AuctionStatusBadge status={a.status} t={t} />
            <Badge tone="neutral">{t.status.format[a.format]}</Badge>
          </div>
          {a.description ? <p>{a.description}</p> : null}
        </div>
        <dl className="f-facts">
          <dt>{t.auction.startsAt}</dt>
          <dd>{formatDateTime(a.startsAt, a.timezone, locale)}</dd>
          <dt>{t.auction.lots}</dt>
          <dd>
            <bdi>{data.lots.length}</bdi>
          </dd>
        </dl>
      </section>
      <section className="f-section">
        <SectionHeader title={t.auction.catalogTitle} subtitle={t.common.lotsCount(data.lots.length)} />
        <LotGrid lots={data.lots} locale={locale} t={t} showAuctionDate={false} />
      </section>
    </div>
  );
}
