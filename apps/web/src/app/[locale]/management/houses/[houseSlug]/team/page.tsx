import type { Metadata } from "next";
import type { HouseDashboardDto, InvitationDto, MemberDto } from "@find/contracts";
import { PageHead } from "@find/ui";
import { TeamManager } from "@/components/manage/TeamManager";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

type Params = Promise<{ locale: string; houseSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.team.title, robots: { index: false } };
}

export default async function TeamPage({ params }: { params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug } = await params;
  const base = `/manage/houses/${encodeURIComponent(houseSlug)}`;
  const [team, dash] = await Promise.all([authedGetOrNotFound<{ members: MemberDto[]; invitations: InvitationDto[] }>(`${base}/team`), authedGetOrNotFound<HouseDashboardDto>(`${base}/dashboard`)]);
  return (
    <>
      <PageHead title={t.team.title} subtitle={t.team.lead} />
      <TeamManager locale={locale} houseSlug={houseSlug} myRole={dash.role} members={team.members} invitations={team.invitations} canManage={dash.permissions.includes("team.manage") && dash.house.status === "ACTIVE"} />
    </>
  );
}
