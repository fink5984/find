import Link from "next/link";
import type { ReactNode } from "react";
import type { ManageAuctionDto } from "@find/contracts";
import { Breadcrumbs, Eyebrow } from "@find/ui";
import { AuctionTabs } from "@/components/manage/WorkspaceNav";
import { PubBadge } from "@/components/manage/shared";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";
import { ws } from "@/lib/routes";

type Params = Promise<{ locale: string; houseSlug: string; auctionSlug: string }>;

export default async function AuctionWorkspaceLayout({ children, params }: { children: ReactNode; params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug, auctionSlug } = await params;
  const auction = await authedGetOrNotFound<ManageAuctionDto>(`/manage/houses/${encodeURIComponent(houseSlug)}/auctions/${encodeURIComponent(auctionSlug)}`);
  const tab = t.auctionForm.tabs;
  return (
    <>
      <Breadcrumbs label={t.a11y.breadcrumbs} linkAs={Link} items={[{ label: t.ws.nav.auctions, href: ws.section(locale, houseSlug, "auctions") }, { label: auction.title }]} />
      <div className="f-pagehead">
        <div>
          <Eyebrow>
            {auction.auctionNumber ? (
              <>
                <bdi>#{auction.auctionNumber}</bdi> ·{" "}
              </>
            ) : null}
            {t.status.format[auction.format]}
          </Eyebrow>
          <h1 data-testid="auction-title">{auction.title}</h1>
        </div>
        <PubBadge status={auction.publicationStatus} t={t} />
      </div>
      <AuctionTabs
        label={auction.title}
        items={[
          { href: ws.auction(locale, houseSlug, auction.slug), label: tab.details, exact: true },
          { href: ws.auction(locale, houseSlug, auction.slug, "catalog"), label: tab.catalog },
          { href: ws.auction(locale, houseSlug, auction.slug, "import"), label: tab.import },
          { href: ws.auction(locale, houseSlug, auction.slug, "media"), label: tab.media },
          { href: ws.auction(locale, houseSlug, auction.slug, "publish"), label: tab.publish },
          { href: ws.auction(locale, houseSlug, auction.slug, "preview"), label: tab.preview },
          { href: ws.auction(locale, houseSlug, auction.slug, "bidding"), label: t.adm.rules.title },
          ...(auction.format === "LIVE" ? [{ href: ws.live(locale, houseSlug, auction.slug), label: t.live.nav }] : []),
        ]}
      />
      {children}
    </>
  );
}
