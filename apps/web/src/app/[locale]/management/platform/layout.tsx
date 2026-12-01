import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { PLATFORM_ROLE_PERMISSIONS, type PlatformPermission } from "@find/contracts";
import { WorkspaceNav } from "@/components/manage/WorkspaceNav";
import { resolveLocale } from "@/lib/page";
import { requireMe } from "@/lib/session";

/**
 * Platform administration. Requires platform permissions (SUPER_ADMIN); the API enforces every
 * permission on every call — the navigation only hides what the user cannot use.
 */
export default async function AdminLayout({ children, params }: { children: ReactNode; params: Promise<{ locale: string }> }) {
  const { locale, t } = await resolveLocale(params);
  const me = await requireMe(locale, `/${locale}/management/platform`);
  // An API that predates Phase 04.5 sends no platformPermissions: derive them from the role
  // (the API still enforces every permission on every call).
  const perms: readonly PlatformPermission[] = me.platformPermissions ?? (me.platformRole === "SUPER_ADMIN" ? PLATFORM_ROLE_PERMISSIONS.SUPER_ADMIN : []);
  if (me.platformRole !== "SUPER_ADMIN" || !perms.length) notFound();
  const can = (p: PlatformPermission) => perms.includes(p);
  const n = t.adm.nav;
  const base = `/${locale}/management/platform`;
  const items = [
    { href: base, label: n.overview, exact: true, ok: can("platform.view") },
    { href: `${base}/houses`, label: n.houses, ok: can("platform.view") },
    { href: `${base}/users`, label: n.users, ok: can("platform.users") },
    { href: `${base}/auctions`, label: n.auctions, ok: can("platform.view") },
    { href: `${base}/live`, label: n.live, ok: can("platform.view") },
    { href: `${base}/categories`, label: n.categories, ok: can("platform.categories") },
    { href: `${base}/pricing`, label: n.pricing, ok: can("platform.pricing") },
    { href: `${base}/content`, label: n.content, ok: can("platform.content") },
    { href: `${base}/integrations`, label: n.integrations, ok: can("platform.system") },
    { href: `${base}/broadcasts`, label: t.mg.broadcasts.nav, ok: can("platform.system") },
    { href: `${base}/broadcasts`, label: t.mg.broadcasts.nav, ok: can("platform.system") },
    { href: `${base}/health`, label: n.health, ok: can("platform.system") },
    { href: `${base}/audit`, label: n.audit, ok: can("platform.audit") },
    { href: `${base}/security`, label: n.security, ok: can("platform.users") },
    { href: `${base}/settings`, label: n.settings, ok: can("platform.settings") },
  ].filter((i) => i.ok);
  return (
    <div className="f-workspace">
      <WorkspaceNav eyebrow={t.account.platformAdmin} title={t.admin.title} label={t.admin.title} items={items} />
      <div className="f-workspace__main">{children}</div>
    </div>
  );
}
