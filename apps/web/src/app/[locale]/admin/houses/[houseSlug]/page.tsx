import type { Metadata } from "next";
import Link from "next/link";
import type { AdminHouseDto, InvitationDto, ManageAuctionSummaryDto, MemberDto, PageDto } from "@find/contracts";
import { Badge, Breadcrumbs, Notice, PageHead, Panel } from "@find/ui";
import { AdminHouseActions } from "@/components/admin/AdminForms";
import { AuctionsTable } from "@/components/manage/shared";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

type Params = Promise<{ locale: string; houseSlug: string }>;

export const metadata: Metadata = { robots: { index: false } };

export default async function AdminHousePage({ params }: { params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug } = await params;
  const base = `/admin/houses/${encodeURIComponent(houseSlug)}`;
  const [house, team, auctions] = await Promise.all([
    authedGetOrNotFound<AdminHouseDto>(base),
    authedGetOrNotFound<{ members: MemberDto[]; invitations: InvitationDto[] }>(`${base}/members`),
    authedGetOrNotFound<PageDto<ManageAuctionSummaryDto>>(`${base}/auctions`, { pageSize: 60 }),
  ]);
  const a = t.admin;
  return (
    <div className="f-stack">
      <Breadcrumbs label={t.a11y.breadcrumbs} linkAs={Link} items={[{ label: a.houses, href: `/${locale}/admin` }, { label: house.name }]} />
      <PageHead title={house.name} subtitle={<bdi>{house.slug}</bdi>} action={<Badge tone={house.status === "ACTIVE" ? "positive" : "negative"}>{house.status === "ACTIVE" ? a.active : a.suspended}</Badge>} />
      <div className="f-split">
        <AdminHouseActions locale={locale} house={house} />
        <Panel title={a.members} id="members">
          {team.members.length === 0 && team.invitations.length === 0 ? <Notice>{t.team.noPending}</Notice> : null}
          <ul className="f-list" data-testid="admin-members">
            {team.members.map((m) => (
              <li key={m.id}>
                <div>
                  <strong>{m.user.name}</strong>
                  <div className="f-meta">
                    <bdi>{m.user.email}</bdi>
                  </div>
                </div>
                <span>
                  {t.roles[m.role]} · {t.team.memberStatus[m.status]}
                </span>
              </li>
            ))}
            {team.invitations.map((i) => (
              <li key={i.id}>
                <bdi>{i.email}</bdi>
                <span className="f-meta">
                  {t.roles[i.role]} · {i.status}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
      <Panel title={a.auctionsTitle} id="auctions">
        {auctions.items.length ? <AuctionsTable items={auctions.items} locale={locale} t={t} houseSlug={houseSlug} readOnlyLinks /> : <Notice>{t.auctions.emptyTitle}</Notice>}
      </Panel>
    </div>
  );
}
