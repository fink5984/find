import type { Metadata } from "next";
import { BuyerLiveRoom } from "@/components/live/BuyerLiveRoom";
import { api } from "@/lib/api";
import { resolveLocale, safeDecode } from "@/lib/page";
import { getMe } from "@/lib/session";

export const dynamic = "force-dynamic";
type Params = Promise<{ locale: string; houseSlug: string; auctionSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.live.liveRoom };
}

/** Buyer Live Room: 404 unless the auction is public and has a production live session. */
export default async function LiveRoomPage({ params }: { params: Params }) {
  const { locale } = await resolveLocale(params);
  const p = await params;
  const houseSlug = safeDecode(p.houseSlug);
  const auctionSlug = safeDecode(p.auctionSlug);
  const [room, me] = await Promise.all([api.liveRoom(houseSlug, auctionSlug), getMe()]);
  return (
    <>
      <BuyerLiveRoom locale={locale} houseSlug={houseSlug} auctionSlug={auctionSlug} initial={room} signedIn={Boolean(me)} />
    </>
  );
}
