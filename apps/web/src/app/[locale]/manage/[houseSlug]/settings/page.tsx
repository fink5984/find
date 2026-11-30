import type { Metadata } from "next";
import type { HouseDashboardDto, ManageHouseDto } from "@find/contracts";
import { PageHead } from "@find/ui";
import { HouseSettingsForm } from "@/components/manage/TeamManager";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

type Params = Promise<{ locale: string; houseSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.settings.title, robots: { index: false } };
}

export default async function SettingsPage({ params }: { params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug } = await params;
  const base = `/manage/houses/${encodeURIComponent(houseSlug)}`;
  const [house, dash] = await Promise.all([authedGetOrNotFound<ManageHouseDto>(`${base}/settings`), authedGetOrNotFound<HouseDashboardDto>(`${base}/dashboard`)]);
  return (
    <>
      <PageHead title={t.settings.title} subtitle={t.settings.lead} />
      <HouseSettingsForm locale={locale} houseSlug={houseSlug} house={house} canEdit={dash.permissions.includes("house.settings") && dash.house.status === "ACTIVE"} />
    </>
  );
}
