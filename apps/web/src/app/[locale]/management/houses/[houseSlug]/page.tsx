import type { Metadata } from "next";
import Link from "next/link";
import type { HouseDashboardDto } from "@find/contracts";
import { buttonClass, Icon, Notice, PageHead, Panel, Stat } from "@find/ui";
import { ActivityList, AuctionsTable } from "@/components/manage/shared";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";
import { routes, ws } from "@/lib/routes";
import { requireMe } from "@/lib/session";

type Params = Promise<{ locale: string; houseSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.ws.nav.overview, robots: { index: false } };
}

export default async function OverviewPage({ params }: { params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug } = await params;
  const me = await requireMe(locale, ws.house(locale, houseSlug));
  const d = await authedGetOrNotFound<HouseDashboardDto>(`/manage/houses/${encodeURIComponent(houseSlug)}/dashboard`);
  const canEdit = d.permissions.includes("auction.edit") && d.house.status === "ACTIVE";

  return (
    <>
      <PageHead
        eyebrow={d.house.name}
        title={t.ws.greeting(me.name.split(" ")[0] ?? me.name)}
        subtitle={t.ws.overviewLead}
        action={
          canEdit ? (
            <Link className={buttonClass()} href={ws.newAuction(locale, houseSlug)} data-testid="new-auction">
              <Icon name="plus" size={17} /> {t.ws.newAuction}
            </Link>
          ) : null
        }
      />
      <div className="f-stats">
        <Stat label={t.ws.stats.upcoming} value={d.counts.upcomingAuctions} />
        <Stat label={t.ws.stats.drafts} value={d.counts.draftAuctions} />
        <Stat label={t.ws.stats.scheduled} value={d.counts.scheduledAuctions} />
        <Stat label={t.ws.stats.published} value={d.counts.publishedAuctions} />
        <Stat label={t.ws.stats.lots} value={d.counts.totalLots} />
        <Stat label={t.ws.stats.pending} value={d.counts.pendingRegistrations} />
      </div>

      <div className="f-split">
        <Panel title={t.ws.upcomingTitle} id="upcoming-title" action={<Link className="f-textbtn" href={ws.section(locale, houseSlug, "auctions")}>{t.ws.nav.auctions} <Icon name="arrow" /></Link>}>
          {d.upcoming.length ? <AuctionsTable items={d.upcoming} locale={locale} t={t} houseSlug={houseSlug} /> : <Notice>{t.home.emptyAuctions}</Notice>}
        </Panel>
        <div className="f-stack">
          <Panel title={t.ws.tasks} id="tasks-title">
            {d.tasks.length ? (
              <ul className="f-list" data-testid="tasks">
                {d.tasks.map((task, i) => (
                  <li key={i}>
                    <div>
                      <strong>{t.ws.task[task.code]?.(task.count) ?? task.code}</strong>
                      <div className="f-meta">{task.auctionTitle}</div>
                    </div>
                    <Link className="f-textbtn" href={task.code === "PENDING_REGISTRATIONS" ? ws.section(locale, houseSlug, "bidders") : ws.auction(locale, houseSlug, task.auctionSlug, task.code === "LOTS_WITHOUT_IMAGES" ? "media" : task.code === "DRAFT_NOT_PUBLISHED" ? "publish" : "catalog")}>
                      {t.ws.open} <Icon name="arrow" />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <Notice tone="success">{t.ws.noTasks}</Notice>
            )}
          </Panel>
          <Panel title={t.ws.quick} id="quick-title" tone="warm">
            <div className="f-inline">
              {canEdit ? (
                <Link className={buttonClass({ size: "sm" })} href={ws.newAuction(locale, houseSlug)}>
                  {t.ws.newAuction}
                </Link>
              ) : null}
              <Link className={buttonClass({ size: "sm", variant: "outline" })} href={ws.section(locale, houseSlug, "bidders")}>
                {t.ws.nav.bidders}
              </Link>
              <Link className={buttonClass({ size: "sm", variant: "outline" })} href={routes.house(locale, houseSlug)}>
                {t.ws.viewPublic}
              </Link>
            </div>
          </Panel>
          <Panel title={t.ws.recent} id="recent-title">
            {d.recentActivity.length ? <ActivityList items={d.recentActivity} locale={locale} /> : <Notice>{t.ws.noActivity}</Notice>}
          </Panel>
        </div>
      </div>
    </>
  );
}
