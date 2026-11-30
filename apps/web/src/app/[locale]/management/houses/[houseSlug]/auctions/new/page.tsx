import type { Metadata } from "next";
import Link from "next/link";
import type { HouseDashboardDto, ManageHouseDto } from "@find/contracts";
import { Breadcrumbs, PageHead } from "@find/ui";
import { AuctionForm } from "@/components/manage/AuctionForm";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";
import { ws } from "@/lib/routes";

type Params = Promise<{ locale: string; houseSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.auctionForm.newTitle, robots: { index: false } };
}

export default async function NewAuctionPage({ params }: { params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug } = await params;
  const base = `/manage/houses/${encodeURIComponent(houseSlug)}`;
  const [house, dash] = await Promise.all([authedGetOrNotFound<ManageHouseDto>(`${base}/settings`), authedGetOrNotFound<HouseDashboardDto>(`${base}/dashboard`)]);
  return (
    <>
      <Breadcrumbs label={t.a11y.breadcrumbs} linkAs={Link} items={[{ label: t.ws.nav.auctions, href: ws.section(locale, houseSlug, "auctions") }, { label: t.auctionForm.newTitle }]} />
      <PageHead title={t.auctionForm.newTitle} />
      <AuctionForm locale={locale} houseSlug={houseSlug} defaultCurrency={house.defaultCurrency} defaultTimezone={house.timezone} canEdit={dash.permissions.includes("auction.edit")} />
    </>
  );
}
