import type { Metadata } from "next";
import { BuyerLiveRoom } from "@/components/live/BuyerLiveRoom";
import { resolveLocale } from "@/lib/page";

type Params = Promise<{ locale: string; houseSlug: string; auctionSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.live.buyerPreview, robots: { index: false } };
}

/** Staff preview of the buyer room (works for rehearsals; bidding disabled). */
export default async function Page({ params }: { params: Params }) {
  const { locale } = await resolveLocale(params);
  const { houseSlug, auctionSlug } = await params;
  return <BuyerLiveRoom locale={locale} houseSlug={houseSlug} auctionSlug={auctionSlug} initial={null} signedIn preview />;
}
