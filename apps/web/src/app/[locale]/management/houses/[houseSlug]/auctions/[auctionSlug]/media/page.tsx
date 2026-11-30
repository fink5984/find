import type { HouseDashboardDto } from "@find/contracts";
import { MediaManager } from "@/components/manage/MediaManager";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

type Params = Promise<{ locale: string; houseSlug: string; auctionSlug: string }>;

export const metadata = { robots: { index: false } };

export default async function MediaPage({ params }: { params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug, auctionSlug } = await params;
  const dash = await authedGetOrNotFound<HouseDashboardDto>(`/manage/houses/${encodeURIComponent(houseSlug)}/dashboard`);
  const active = dash.house.status === "ACTIVE";
  return (
    <>
      <h2 className="f-visually-hidden">{t.media.title}</h2>
      <MediaManager locale={locale} houseSlug={houseSlug} auctionSlug={auctionSlug} canUpload={active && dash.permissions.includes("media.upload")} canEdit={active && dash.permissions.includes("catalog.edit")} />
    </>
  );
}
