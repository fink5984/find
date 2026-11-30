import type { Metadata } from "next";
import Link from "next/link";
import { bpsToPercent, type MyWinDto, type PageDto } from "@find/contracts";
import { Amount, Art, Badge, Notice, PageHead } from "@find/ui";
import { NoResults, ResultsPagination } from "@/components/catalog";
import { formatMoney } from "@/i18n/format";
import { authedGet } from "@/lib/api";
import { resolveLocale, type LocaleParams, type SearchParamsPromise } from "@/lib/page";
import { accountRoutes, routes } from "@/lib/routes";
import { parsePage } from "@/lib/search-params";
import { requireMe } from "@/lib/session";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.me.wins.title, robots: { index: false } };
}

const PAGE_SIZE = 20;

/** Wins — authoritative engine awards. No payment or settlement here (Phase 06). */
export default async function MyWinsPage({ params, searchParams }: { params: LocaleParams; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  await requireMe(locale, accountRoutes.wins(locale));
  const sp = await searchParams;
  const page = parsePage(typeof sp.page === "string" ? sp.page : undefined);
  const list = await authedGet<PageDto<MyWinDto>>("/me/wins", { page, pageSize: PAGE_SIZE });
  const W = t.me.wins;
  return (
    <>
      <PageHead title={W.title} subtitle={W.lead} />
      {list.items.length ? (
        <>
          <Notice>{W.settlementNote}</Notice>
          <ul className="f-rows" data-testid="my-wins">
            {list.items.map((w) => {
              const subtotal = w.buyerPremium ? { amountMinor: (BigInt(w.hammer.amountMinor) + BigInt(w.buyerPremium.amountMinor)).toString(), currency: w.hammer.currency } : null;
              return (
                <li key={`${w.lot.house.slug}/${w.lot.auction.slug}/${w.lot.lotNumber}`}>
                  <Art image={w.lot.primaryImage} emptyLabel={t.common.noImage} alt="" />
                  <div>
                    <div className="f-meta">
                      {w.lot.house.name} · {w.lot.auction.title} · {t.common.lot(w.lot.lotNumber)}
                    </div>
                    <Link href={routes.lot(locale, w.lot.house.slug, w.lot.auction.slug, w.lot.lotNumber)}>
                      <strong>{w.lot.title}</strong>
                    </Link>
                    {w.contactInfo ? (
                      <div className="f-meta" style={{ whiteSpace: "pre-line" }}>
                        {W.contact}: {w.contactInfo}
                      </div>
                    ) : null}
                    {w.collectionInfo ? (
                      <div className="f-meta" style={{ whiteSpace: "pre-line" }}>
                        {W.collection}: {w.collectionInfo}
                      </div>
                    ) : null}
                  </div>
                  <div style={{ textAlign: "end" }}>
                    <Badge tone={w.status === "VOIDED" ? "negative" : "positive"}>{W.status[w.status]}</Badge>
                    <div>
                      {W.hammer}: <Amount>{formatMoney(w.hammer, locale)}</Amount>
                    </div>
                    {w.buyerPremium && w.buyerPremiumBps ? (
                      <div className="f-meta">
                        {W.premium(bpsToPercent(w.buyerPremiumBps))}: <Amount>{formatMoney(w.buyerPremium, locale)}</Amount>
                      </div>
                    ) : null}
                    {subtotal ? (
                      <div>
                        <strong>
                          {W.subtotal}: <Amount>{formatMoney(subtotal, locale)}</Amount>
                        </strong>
                      </div>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <NoResults title={W.empty} />
      )}
      <ResultsPagination page={page} pageSize={PAGE_SIZE} total={list.total} totalPages={list.totalPages} hrefForPage={(p) => `${accountRoutes.wins(locale)}?page=${p}`} t={t} />
    </>
  );
}
