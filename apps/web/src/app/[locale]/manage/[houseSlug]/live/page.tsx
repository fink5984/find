import type { Metadata } from "next";
import Link from "next/link";
import type { ManageAuctionSummaryDto, PageDto } from "@find/contracts";
import { Badge, buttonClass, EmptyState, PageHead } from "@find/ui";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";
import { ws } from "@/lib/routes";

type Params = Promise<{ locale: string; houseSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.live.nav, robots: { index: false } };
}

/** Live auction management: the house's live-format auctions and their studio entry points. */
export default async function LiveManagePage({ params }: { params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug } = await params;
  const list = await authedGetOrNotFound<PageDto<ManageAuctionSummaryDto>>(`/manage/houses/${encodeURIComponent(houseSlug)}/auctions`, { page: 1, pageSize: 100 });
  const live = list.items.filter((a) => a.format === "LIVE");
  return (
    <>
      <PageHead title={t.live.nav} subtitle={t.live.liveFormatOnly} />
      {live.length === 0 ? (
        <EmptyState title={t.live.noSession} />
      ) : (
        <ul className="f-live__list" data-testid="live-manage-list">
          {live.map((a) => (
            <li key={a.slug}>
              <Badge tone={a.runState === "OPEN" ? "live" : "neutral"}>{t.runState[a.runState] ?? a.runState}</Badge>
              <span className="f-live__grow">{a.title}</span>
              <Link className={buttonClass({ size: "sm", variant: "outline" })} href={ws.live(locale, houseSlug, a.slug)}>
                {t.live.prep}
              </Link>
              <Link className={buttonClass({ size: "sm" })} href={ws.live(locale, houseSlug, a.slug, "studio")}>
                {t.live.clerk}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
