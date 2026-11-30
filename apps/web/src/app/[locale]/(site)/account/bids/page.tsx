import type { Metadata } from "next";
import Link from "next/link";
import type { MyBidDto, PageDto } from "@find/contracts";
import { Amount, Art, Badge, PageHead, type BadgeTone } from "@find/ui";
import { NoResults, ResultsPagination } from "@/components/catalog";
import { formatMoney } from "@/i18n/format";
import { authedGet } from "@/lib/api";
import { resolveLocale, type LocaleParams, type SearchParamsPromise } from "@/lib/page";
import { accountRoutes, routes } from "@/lib/routes";
import { parsePage } from "@/lib/search-params";
import { requireMe } from "@/lib/session";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.me.bids.title, robots: { index: false } };
}

const TONE: Record<MyBidDto["status"], BadgeTone> = { LEADING: "positive", OUTBID: "negative", WON: "positive", LOST: "neutral", NOT_SOLD: "neutral", CLOSED: "neutral" };
const PAGE_SIZE = 20;

/** My bids — from the engine's accepted bids (own bids and own maximum only). */
export default async function MyBidsPage({ params, searchParams }: { params: LocaleParams; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  await requireMe(locale, accountRoutes.bids(locale));
  const page = parsePage(typeof (await searchParams).page === "string" ? ((await searchParams).page as string) : undefined);
  const list = await authedGet<PageDto<MyBidDto>>("/me/bids", { page, pageSize: PAGE_SIZE });
  const B = t.me.bids;
  return (
    <>
      <PageHead title={B.title} subtitle={B.lead} />
      {list.items.length ? (
        <ul className="f-rows" data-testid="my-bids">
          {list.items.map((b) => (
            <li key={`${b.lot.house.slug}/${b.lot.auction.slug}/${b.lot.lotNumber}`} data-status={b.status}>
              <Art image={b.lot.primaryImage} emptyLabel={t.common.noImage} alt="" />
              <div>
                <div className="f-meta">
                  {b.lot.house.name} · {b.lot.auction.title} · {t.common.lot(b.lot.lotNumber)}
                </div>
                <Link href={routes.lot(locale, b.lot.house.slug, b.lot.auction.slug, b.lot.lotNumber)}>
                  <strong>{b.lot.title}</strong>
                </Link>
                <div className="f-meta">
                  {B.myBids(b.myBidCount)}
                  {b.myHighestBid ? (
                    <>
                      {" · "}
                      {B.myHighest}: <Amount>{formatMoney(b.myHighestBid, locale)}</Amount>
                    </>
                  ) : null}
                  {b.myMaximum ? (
                    <>
                      {" · "}
                      {B.myMax}: <Amount>{formatMoney(b.myMaximum, locale)}</Amount>
                    </>
                  ) : null}
                </div>
              </div>
              <div style={{ textAlign: "end" }}>
                <Badge tone={TONE[b.status]}>{B.status[b.status]}</Badge>
                {b.currentPrice ? (
                  <div className="f-meta">
                    {B.current}: <Amount>{formatMoney(b.currentPrice, locale)}</Amount>
                  </div>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <NoResults title={B.empty} />
      )}
      <ResultsPagination page={page} pageSize={PAGE_SIZE} total={list.total} totalPages={list.totalPages} hrefForPage={(p) => `${accountRoutes.bids(locale)}?page=${p}`} t={t} />
    </>
  );
}
