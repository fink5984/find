import type { Metadata } from "next";
import { BroadcastStudio } from "@/components/live/BroadcastStudio";
import { resolveLocale } from "@/lib/page";

type Params = Promise<{ locale: string; houseSlug: string; auctionSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.live.broadcastStudio, robots: { index: false } };
}

/** Broadcast Studio — permissions enforced by the API on every request. */
export default async function Page({ params }: { params: Params }) {
  const { locale } = await resolveLocale(params);
  const { houseSlug, auctionSlug } = await params;
  return <BroadcastStudio locale={locale} houseSlug={houseSlug} auctionSlug={auctionSlug} />;
}
