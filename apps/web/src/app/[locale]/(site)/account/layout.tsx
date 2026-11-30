import type { ReactNode } from "react";
import { WorkspaceNav } from "@/components/manage/WorkspaceNav";
import { resolveLocale } from "@/lib/page";
import { accountRoutes as r } from "@/lib/routes";
import { requireMe } from "@/lib/session";

/**
 * Personal account (public site, Phase 04.6) — the buyer's own data; not a management interface.
 * Every page reads real data through the authenticated API.
 */
export default async function AccountLayout({ children, params }: { children: ReactNode; params: Promise<{ locale: string }> }) {
  const { locale, t } = await resolveLocale(params);
  const me = await requireMe(locale, r.overview(locale));
  const M = t.me.menu;
  const items = [
    { href: r.overview(locale), label: M.overview, exact: true },
    { href: r.profile(locale), label: M.profile },
    { href: r.favorites(locale), label: M.favorites },
    { href: r.notifications(locale), label: M.notifications },
    { href: r.bids(locale), label: M.bids },
    { href: r.wins(locale), label: M.wins },
    { href: r.registrations(locale), label: M.registrations },
    { href: r.following(locale), label: M.following },
    { href: r.searches(locale), label: M.searches },
    { href: r.settings(locale), label: M.settings },
  ];
  return (
    <div className="f-acct">
      <WorkspaceNav eyebrow={t.me.nav} title={me.name} label={t.me.nav} items={items} />
      <div className="f-workspace__main">{children}</div>
    </div>
  );
}
