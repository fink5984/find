import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import type { HouseDashboardDto } from "@find/contracts";
import { Notice } from "@find/ui";
import { WorkspaceNav } from "@/components/manage/WorkspaceNav";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";
import { ws } from "@/lib/routes";
import { requireMe } from "@/lib/session";

type Params = Promise<{ locale: string; houseSlug: string }>;

/**
 * House workspace shell. Membership is checked server-side by the API on every request; here we
 * only shape navigation from the effective permissions (non-members get a 404).
 */
export default async function WorkspaceLayout({ children, params }: { children: ReactNode; params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug } = await params;
  const me = await requireMe(locale, ws.house(locale, houseSlug));
  const membership = me.memberships.find((m) => m.house.slug === houseSlug);
  if (!membership) notFound();
  const dash = await authedGetOrNotFound<HouseDashboardDto>(`/manage/houses/${encodeURIComponent(houseSlug)}/dashboard`);
  const can = (p: string) => membership.permissions.includes(p as never);

  const items = [
    { href: ws.house(locale, houseSlug), label: t.ws.nav.overview, exact: true },
    { href: ws.section(locale, houseSlug, "auctions"), label: t.ws.nav.auctions },
    { href: ws.section(locale, houseSlug, "catalogs"), label: t.ws.nav.catalogs },
    ...(can("bidders.view") ? [{ href: ws.section(locale, houseSlug, "bidders"), label: t.ws.nav.bidders, count: dash.counts.pendingRegistrations }] : []),
    ...(can("bidders.view") ? [{ href: ws.section(locale, houseSlug, "inquiries"), label: t.mg.inquiries.nav }] : []),
    ...(can("live.view") || can("auction.operate") ? [{ href: ws.section(locale, houseSlug, "live"), label: t.live.nav }] : []),
    ...(can("catalog.view") ? [{ href: ws.section(locale, houseSlug, "results"), label: t.adm.ws.results }] : []),
    ...(can("team.view") ? [{ href: ws.section(locale, houseSlug, "team"), label: t.ws.nav.team }] : []),
    ...(can("house.view") ? [{ href: ws.section(locale, houseSlug, "reports"), label: t.adm.ws.reports }] : []),
    ...(can("audit.view") ? [{ href: ws.section(locale, houseSlug, "activity"), label: t.ws.nav.activity }] : []),
    ...(can("house.view") ? [{ href: ws.section(locale, houseSlug, "settings"), label: t.ws.nav.settings }] : []),
  ];

  return (
    <div className="f-workspace">
      <WorkspaceNav eyebrow={t.roles[membership.role]} title={membership.house.name} label={t.ws.workspace} items={items} />
      <div className="f-workspace__main">
        {membership.house.status === "SUSPENDED" ? <Notice tone="warning">{t.ws.suspended}</Notice> : null}
        {children}
      </div>
    </div>
  );
}
