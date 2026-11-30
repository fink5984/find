import type { HouseDashboardDto, ManageAuctionDto } from "@find/contracts";
import { CatalogEditor } from "@/components/manage/CatalogEditor";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

type Params = Promise<{ locale: string; houseSlug: string; auctionSlug: string }>;

export const metadata = { robots: { index: false } };

export default async function CatalogPage({ params }: { params: Params }) {
  const { locale } = await resolveLocale(params);
  const { houseSlug, auctionSlug } = await params;
  const base = `/manage/houses/${encodeURIComponent(houseSlug)}`;
  const [auction, dash] = await Promise.all([authedGetOrNotFound<ManageAuctionDto>(`${base}/auctions/${encodeURIComponent(auctionSlug)}`), authedGetOrNotFound<HouseDashboardDto>(`${base}/dashboard`)]);
  const canEdit = dash.permissions.includes("catalog.edit") && dash.house.status === "ACTIVE" && !["CANCELLED", "ARCHIVED"].includes(auction.publicationStatus);
  return <CatalogEditor locale={locale} houseSlug={houseSlug} auctionSlug={auction.slug} currency={auction.currency} canEdit={canEdit} />;
}
