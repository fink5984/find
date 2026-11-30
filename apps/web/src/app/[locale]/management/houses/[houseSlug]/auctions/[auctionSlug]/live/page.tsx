import type { Metadata } from "next";
import { LivePrep } from "@/components/live/LivePrep";
import { resolveLocale } from "@/lib/page";

type Params = Promise<{ locale: string; houseSlug: string; auctionSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.live.prep, robots: { index: false } };
}

/** Live session preparation and configuration — permissions enforced by the API on every request. */
export default async function Page({ params }: { params: Params }) {
  const { locale } = await resolveLocale(params);
  const { houseSlug, auctionSlug } = await params;
  return <LivePrep locale={locale} houseSlug={houseSlug} auctionSlug={auctionSlug} />;
}
