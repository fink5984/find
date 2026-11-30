import type { HouseDashboardDto, ManageAuctionDto, PublicationCheckDto, PublicationEventDto } from "@find/contracts";
import { PublishPanel } from "@/components/manage/PublishPanel";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

type Params = Promise<{ locale: string; houseSlug: string; auctionSlug: string }>;

export const metadata = { robots: { index: false } };

export default async function PublishPage({ params }: { params: Params }) {
  const { locale } = await resolveLocale(params);
  const { houseSlug, auctionSlug } = await params;
  const base = `/manage/houses/${encodeURIComponent(houseSlug)}`;
  const a = `${base}/auctions/${encodeURIComponent(auctionSlug)}`;
  const [auction, check, history, dash] = await Promise.all([
    authedGetOrNotFound<ManageAuctionDto>(a),
    authedGetOrNotFound<PublicationCheckDto>(`${a}/publication-check`),
    authedGetOrNotFound<PublicationEventDto[]>(`${a}/publication-history`),
    authedGetOrNotFound<HouseDashboardDto>(`${base}/dashboard`),
  ]);
  return <PublishPanel locale={locale} houseSlug={houseSlug} auction={auction} check={check} history={history} canPublish={dash.permissions.includes("auction.publish") && dash.house.status === "ACTIVE"} />;
}
