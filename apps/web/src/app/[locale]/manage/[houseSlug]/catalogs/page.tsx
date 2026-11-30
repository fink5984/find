import type { Metadata } from "next";
import Link from "next/link";
import type { ManageAuctionSummaryDto, PageDto } from "@find/contracts";
import { buttonClass, Notice, PageHead } from "@find/ui";
import { PubBadge } from "@/components/manage/shared";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";
import { ws } from "@/lib/routes";

type Params = Promise<{ locale: string; houseSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.ws.nav.catalogs, robots: { index: false } };
}

export default async function CatalogsPage({ params }: { params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug } = await params;
  const list = await authedGetOrNotFound<PageDto<ManageAuctionSummaryDto>>(`/manage/houses/${encodeURIComponent(houseSlug)}/auctions`, { pageSize: 60 });
  const tab = t.auctionForm.tabs;
  return (
    <>
      <PageHead title={t.ws.nav.catalogs} subtitle={t.ws.catalogsLead} />
      {list.items.length === 0 ? <Notice>{t.auctions.emptyTitle}</Notice> : null}
      <ul className="f-stack" style={{ listStyle: "none", padding: 0 }}>
        {list.items.map((a) => (
          <li key={a.id} className="f-panel">
            <div className="f-panel__head">
              <div>
                <h2 style={{ fontSize: 18 }}>{a.title}</h2>
                <div className="f-meta">
                  <bdi>
                    {a.publishedLotCount}/{a.lotCount}
                  </bdi>{" "}
                  {t.ws.columns.lots}
                </div>
              </div>
              <PubBadge status={a.publicationStatus} t={t} />
            </div>
            <div className="f-inline">
              <Link className={buttonClass({ size: "sm" })} href={ws.auction(locale, houseSlug, a.slug, "catalog")}>
                {tab.catalog}
              </Link>
              <Link className={buttonClass({ size: "sm", variant: "outline" })} href={ws.auction(locale, houseSlug, a.slug, "import")}>
                {tab.import}
              </Link>
              <Link className={buttonClass({ size: "sm", variant: "outline" })} href={ws.auction(locale, houseSlug, a.slug, "media")}>
                {tab.media}
              </Link>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
