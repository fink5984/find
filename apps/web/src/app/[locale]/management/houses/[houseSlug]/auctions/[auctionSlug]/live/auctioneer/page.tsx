import type { Metadata } from "next";
import { ClerkStudio } from "@/components/live/StaffLive";
import { resolveLocale } from "@/lib/page";

type Params = Promise<{ locale: string; houseSlug: string; auctionSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.live.auctioneer, robots: { index: false } };
}

/** Auctioneer View (read-only unless this client holds control) — permissions enforced by the API on every request. */
export default async function Page({ params }: { params: Params }) {
  const { locale } = await resolveLocale(params);
  const { houseSlug, auctionSlug } = await params;
  return <ClerkStudio locale={locale} houseSlug={houseSlug} auctionSlug={auctionSlug} mode="auctioneer" />;
}
