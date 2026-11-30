import type { Metadata } from "next";
import Link from "next/link";
import { Badge, buttonClass, EmptyState, PageHead } from "@find/ui";
import { api } from "@/lib/api";
import { resolveLocale, type LocaleParams } from "@/lib/page";
import { routes } from "@/lib/routes";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.live.listTitle };
}

/** Public list of live auctions (production sessions of public auctions only). */
export default async function LiveAuctionsPage({ params }: { params: LocaleParams }) {
  const { locale, t } = await resolveLocale(params);
  const rows = await api.liveAuctions().catch(() => []);
  return (
    <>
      <PageHead title={t.live.listTitle} subtitle={t.live.listLead} />
      {rows.length === 0 ? (
        <EmptyState title={t.live.listEmpty} />
      ) : (
        <ul className="f-live__list" data-testid="live-auctions">
          {rows.map((r) => (
            <li key={`${r.houseSlug}/${r.auctionSlug}`}>
              <Badge tone={r.status === "LIVE" ? "live" : "neutral"}>{t.live.status[r.status]}</Badge>
              <span className="f-live__grow">
                {r.title} · {r.houseName}
                {r.currentLotNumber ? (
                  <>
                    {" "}
                    · {t.live.lot} <bdi>{r.currentLotNumber}</bdi>
                  </>
                ) : null}
              </span>
              <Link className={buttonClass({ size: "sm" })} href={routes.liveRoom(locale, r.houseSlug, r.auctionSlug)}>
                {t.live.enterRoom}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
