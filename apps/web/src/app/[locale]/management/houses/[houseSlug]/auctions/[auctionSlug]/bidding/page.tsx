import type { Metadata } from "next";
import type { HouseDashboardDto, ManageAuctionDto } from "@find/contracts";
import { EngineControls, RulesEditor } from "@/components/manage/BiddingAdmin";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

type Params = Promise<{ locale: string; houseSlug: string; auctionSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.adm.rules.title, robots: { index: false } };
}

/** Auction bidding rules (versioned) and engine management (live auctions: the studio). */
export default async function BiddingPage({ params }: { params: Params }) {
  const { locale } = await resolveLocale(params);
  const { houseSlug, auctionSlug } = await params;
  const base = `/manage/houses/${encodeURIComponent(houseSlug)}`;
  const [auction, dash] = await Promise.all([authedGetOrNotFound<ManageAuctionDto>(`${base}/auctions/${encodeURIComponent(auctionSlug)}`), authedGetOrNotFound<HouseDashboardDto>(`${base}/dashboard`)]);
  const can = (p: string) => dash.permissions.includes(p as never);
  return (
    <div className="f-stack" data-testid="auction-bidding">
      <RulesEditor locale={locale} houseSlug={houseSlug} auctionSlug={auctionSlug} canEdit={can("auction.rules")} />
      <EngineControls locale={locale} houseSlug={houseSlug} auctionSlug={auctionSlug} format={auction.format} canOperate={can("auction.operate")} canCorrect={can("auction.correct")} />
    </div>
  );
}
