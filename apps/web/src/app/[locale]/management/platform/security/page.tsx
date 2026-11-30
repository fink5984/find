import type { Metadata } from "next";
import Link from "next/link";
import type { SecurityOverviewDto } from "@find/contracts";
import { Notice, PageHead, Panel, Stat } from "@find/ui";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.adm.nav.security, robots: { index: false } };
}

export default async function AdminSecurityPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale, t } = await resolveLocale(params);
  const s = await authedGetOrNotFound<SecurityOverviewDto>("/admin/security");
  const S = t.adm.security;
  return (
    <div className="f-stack" data-testid="admin-security">
      <PageHead title={S.title} />
      <Notice tone="info">{S.bootstrap}</Notice>
      <Panel title={S.last24h}>
        <div className="f-stats">
          <Stat label={S.signIns} value={<bdi>{s.last24h.signIns}</bdi>} />
          <Stat label={S.failed} value={<bdi>{s.last24h.failedSignIns}</bdi>} />
          <Stat label={S.lockouts} value={<bdi>{s.last24h.lockouts}</bdi>} />
          <Stat label={S.resets} value={<bdi>{s.last24h.passwordResets}</bdi>} />
          <Stat label={S.sessions} value={<bdi>{s.activeSessions}</bdi>} />
          <Stat label={S.suspendedUsers} value={<bdi>{s.suspendedUsers}</bdi>} />
        </div>
      </Panel>
      <Panel title={S.admins}>
        <ul className="f-list">
          {s.superAdmins.map((a) => (
            <li key={a.id}>
              <Link href={`/${locale}/management/platform/users/${a.id}`}>{a.name}</Link>
              <bdi>{a.email}</bdi>
            </li>
          ))}
        </ul>
      </Panel>
      <Panel title={S.policies}>
        <dl className="f-kv">
          {s.policies.flatMap((p) => [<dt key={`${p.label}-k`}>{p.label}</dt>, <dd key={`${p.label}-v`}><bdi>{p.value}</bdi></dd>])}
        </dl>
      </Panel>
    </div>
  );
}
