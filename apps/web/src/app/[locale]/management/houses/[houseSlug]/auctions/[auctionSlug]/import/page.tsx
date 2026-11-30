import type { HouseDashboardDto } from "@find/contracts";
import { ImportWizard } from "@/components/manage/ImportWizard";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

type Params = Promise<{ locale: string; houseSlug: string; auctionSlug: string }>;

export const metadata = { robots: { index: false } };

export default async function ImportPage({ params }: { params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug, auctionSlug } = await params;
  const dash = await authedGetOrNotFound<HouseDashboardDto>(`/manage/houses/${encodeURIComponent(houseSlug)}/dashboard`);
  return (
    <>
      <h2 className="f-visually-hidden">{t.importer.title}</h2>
      <ImportWizard locale={locale} houseSlug={houseSlug} auctionSlug={auctionSlug} canImport={dash.permissions.includes("catalog.import") && dash.house.status === "ACTIVE"} />
    </>
  );
}
