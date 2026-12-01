import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { buttonClass, EmptyState } from "@find/ui";
import { ManagementHeader, type WorkspaceOption } from "@/components/management/ManagementHeader";
import { resolveLocale } from "@/lib/page";
import { accountRoutes, mgmt, ws } from "@/lib/routes";
import { hasManagementAccess, requireMe } from "@/lib/session";
import { publicUrl } from "@/lib/urls";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: { default: t.mg.title, template: `%s · ${t.mg.title}` }, robots: { index: false, follow: false } };
}

/**
 * Management system shell (Phase 04.6) — an interface of its own, separate from the public site:
 * own header (workspace switcher, user and role, management alerts, back to the public site,
 * sign-out), no public navigation, search, banners or footer. Shares only the session, the design
 * tokens and base components. Every page and API call is still authorised server-side; users
 * without any management role get a 404.
 */
export default async function ManagementLayout({ children, params }: { children: ReactNode; params: Promise<{ locale: string }> }) {
  const { locale, t } = await resolveLocale(params);
  const me = await requireMe(locale, mgmt.root(locale));
  if (!hasManagementAccess(me)) notFound();

  const options: WorkspaceOption[] = [
    ...(me.platformRole === "SUPER_ADMIN" ? [{ key: "platform", href: mgmt.platform(locale), match: mgmt.platform(locale), label: t.mg.platform, role: t.mg.superAdmin }] : []),
    ...me.memberships.map((m) => ({ key: m.house.slug, href: ws.house(locale, m.house.slug), match: ws.house(locale, m.house.slug), label: m.house.name, role: t.roles[m.role] })),
  ];

  return (
    <div className="m-shell">
      <a className="f-skip-link" href="#m-main">
        {t.a11y.skipToContent}
      </a>
      <ManagementHeader
        locale={locale}
        homeHref={mgmt.root(locale)}
        userName={me.name}
        userEmail={me.email}
        options={options}
        publicSiteHref={publicUrl(`/${locale}`)}
        alertsHref={`${mgmt.root(locale)}?tab=tasks`}
      />
      <main id="m-main" className="m-main" tabIndex={-1}>
        {/* Phase 04.7: the API refuses management calls without two-factor when required; the shell explains why. */}
        {me.mfaRequired && !me.twoFactorEnabled ? (
          <div className="m-page" data-testid="mfa-required">
            <EmptyState
              title={t.mfa.managementTitle}
              actions={
                <a className={buttonClass()} href={publicUrl(`${accountRoutes.settings(locale)}#mfa-title`)}>
                  {t.mfa.managementAction}
                </a>
              }
            >
              {t.mfa.managementBody}
            </EmptyState>
          </div>
        ) : (
          children
        )}
      </main>
    </div>
  );
}
