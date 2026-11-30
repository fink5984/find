import type { Metadata } from "next";
import type { HouseDashboardDto, ManageAuctionDto, ManageHouseDto } from "@find/contracts";
import { AuctionForm } from "@/components/manage/AuctionForm";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

type Params = Promise<{ locale: string; houseSlug: string; auctionSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.auctionForm.tabs.details, robots: { index: false } };
}

export default async function AuctionDetailsPage({ params }: { params: Params }) {
  const { locale } = await resolveLocale(params);
  const { houseSlug, auctionSlug } = await params;
  const base = `/manage/houses/${encodeURIComponent(houseSlug)}`;
  const [auction, house, dash] = await Promise.all([
    authedGetOrNotFound<ManageAuctionDto>(`${base}/auctions/${encodeURIComponent(auctionSlug)}`),
    authedGetOrNotFound<ManageHouseDto>(`${base}/settings`),
    authedGetOrNotFound<HouseDashboardDto>(`${base}/dashboard`),
  ]);
  return (
    <AuctionForm
      locale={locale}
      houseSlug={houseSlug}
      auction={auction}
      defaultCurrency={house.defaultCurrency}
      defaultTimezone={house.timezone}
      canEdit={dash.permissions.includes("auction.edit") && dash.house.status === "ACTIVE"}
    />
  );
}
