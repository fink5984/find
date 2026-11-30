import type { Metadata } from "next";
import Link from "next/link";
import type { AdminUserDetailDto, AuditEventDto, PageDto } from "@find/contracts";
import { Badge, Breadcrumbs, Notice, PageHead, Panel } from "@find/ui";
import { ActionButton } from "@/components/admin/AdminKit";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

type Params = Promise<{ locale: string; userId: string }>;
export const metadata: Metadata = { robots: { index: false } };

/** User detail: memberships, registrations, sessions count; security actions need re-authentication. */
export default async function AdminUserPage({ params }: { params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { userId } = await params;
  const base = `/admin/users/${encodeURIComponent(userId)}`;
  const [u, audit] = await Promise.all([authedGetOrNotFound<AdminUserDetailDto>(base), authedGetOrNotFound<PageDto<AuditEventDto>>(`${base}/audit`, { pageSize: 25 })]);
  const U = t.adm.users;
  const sec = [
    { name: "password", label: t.adm.password, type: "password" as const, required: true },
    { name: "reason", label: t.adm.reason, required: true },
  ];
  const api = `/api/v1${base}`;
  return (
    <div className="f-stack" data-testid="admin-user">
      <Breadcrumbs label={t.a11y.breadcrumbs} linkAs={Link} items={[{ label: U.title, href: `/${locale}/management/platform/users` }, { label: u.name }]} />
      <PageHead title={u.name} subtitle={<bdi>{u.email}</bdi>} action={<Badge tone={u.status === "ACTIVE" ? "positive" : "negative"}>{u.status}</Badge>} />
      {u.isSelf ? <Notice tone="info">{U.self}</Notice> : (
        <div className="f-inline" data-testid="user-security-actions">
          {u.status === "ACTIVE" ? <ActionButton locale={locale} label={U.suspend} path={`${api}/suspend`} fields={sec} testId="user-suspend" /> : <ActionButton locale={locale} label={U.reactivate} path={`${api}/reactivate`} fields={sec} testId="user-reactivate" />}
          <ActionButton locale={locale} label={U.revoke} path={`${api}/revoke-sessions`} fields={sec} />
          <ActionButton locale={locale} label={u.platformRole === "SUPER_ADMIN" ? U.removeAdmin : U.makeAdmin} path={`${api}/platform-role`} fields={sec} extra={{ role: u.platformRole === "SUPER_ADMIN" ? "USER" : "SUPER_ADMIN" }} />
        </div>
      )}
      <div className="f-split">
        <Panel title={U.memberships}>
          <ul className="f-list">
            {u.memberships.map((m) => (
              <li key={m.house.slug}>
                <Link href={`/${locale}/management/platform/houses/${m.house.slug}`}>{m.house.name}</Link>
                <span>
                  {t.roles[m.role]} · {m.status}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title={U.registrations}>
          <ul className="f-list">
            {u.registrations.map((r) => (
              <li key={`${r.house.slug}/${r.auction.slug}`}>
                <span>
                  {r.auction.title} · {r.house.name}
                </span>
                <span>{t.regStatus[r.status] ?? r.status}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
      <Panel title={U.sessions}>
        <dl className="f-kv">
          <dt>{U.sessions}</dt>
          <dd>
            <bdi>{u.activeSessions}</bdi>
          </dd>
          <dt>{U.lastSignIn}</dt>
          <dd>{u.lastSignInAt ? new Date(u.lastSignInAt).toLocaleString(locale === "he" ? "he-IL" : "en-GB") : "—"}</dd>
          <dt>{U.role}</dt>
          <dd>{u.platformRole}</dd>
        </dl>
      </Panel>
      <Panel title={U.audit}>
        <ul className="f-list">
          {audit.items.map((e) => (
            <li key={e.id}>
              <bdi>{e.action}</bdi>
              <span>
                {e.actor?.name ?? "—"} · {new Date(e.occurredAt).toLocaleString(locale === "he" ? "he-IL" : "en-GB")}
              </span>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}
