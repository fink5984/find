import type { Metadata } from "next";
import Link from "next/link";
import { HOUSE_ROLES, PERMISSIONS, ROLE_PERMISSIONS, type AdminHouseDto, type AuditEventDto, type CommissionAgreementDto, type InvitationDto, type ManageAuctionSummaryDto, type MemberDto, type PageDto } from "@find/contracts";
import { Badge, Breadcrumbs, Notice, PageHead, Panel } from "@find/ui";
import { AdminHouseActions } from "@/components/admin/AdminForms";
import { QuickForm, SettingsEditor, UploadButton } from "@/components/admin/AdminKit";
import { CommissionTable, commissionBody, commissionFields } from "@/components/admin/Commission";
import { AuctionsTable } from "@/components/manage/shared";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";

type Params = Promise<{ locale: string; houseSlug: string }>;

export const metadata: Metadata = { robots: { index: false } };

export default async function AdminHousePage({ params }: { params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug } = await params;
  const base = `/admin/houses/${encodeURIComponent(houseSlug)}`;
  const [house, team, auctions, history, commission] = await Promise.all([
    authedGetOrNotFound<AdminHouseDto>(base),
    authedGetOrNotFound<{ members: MemberDto[]; invitations: InvitationDto[] }>(`${base}/members`),
    authedGetOrNotFound<PageDto<ManageAuctionSummaryDto>>(`${base}/auctions`, { pageSize: 60 }),
    authedGetOrNotFound<PageDto<AuditEventDto>>(`${base}/history`, { pageSize: 25 }),
    authedGetOrNotFound<CommissionAgreementDto[]>(`/admin/pricing/houses/${encodeURIComponent(houseSlug)}/commission`),
  ]);
  const H = t.adm.houses;
  const apiBase = `/api/v1${base}`;
  const a = t.admin;
  return (
    <div className="f-stack">
      <Breadcrumbs label={t.a11y.breadcrumbs} linkAs={Link} items={[{ label: a.houses, href: `/${locale}/admin/houses` }, { label: house.name }]} />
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
      {house.isHistorical ? <Notice tone="warning">{H.historicalNote}</Notice> : null}
      <div className="f-split">
        <Panel title={H.profile} id="house-profile">
          <div className="f-inline">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {house.logo ? <img src={house.logo.url} alt={H.logo} style={{ blockSize: 48 }} /> : null}
            <UploadButton locale={locale} label={`${t.adm.upload} · ${H.logo}`} path={`${apiBase}/images/logo`} />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {house.cover ? <img src={house.cover.url} alt={H.cover} style={{ blockSize: 48 }} /> : null}
            <UploadButton locale={locale} label={`${t.adm.upload} · ${H.cover}`} path={`${apiBase}/images/cover`} />
          </div>
          <QuickForm
            locale={locale}
            method="PATCH"
            path={apiBase}
            submitLabel={t.adm.save}
            testId="admin-house-contact"
            transform={(v) => ({ addressLine: v.addressLine || null, postalCode: v.postalCode || null, contactEmail: v.contactEmail || null, contactPhone: v.contactPhone || null })}
            fields={[
              { name: "addressLine", label: H.address, initial: house.addressLine },
              { name: "postalCode", label: H.postal, initial: house.postalCode, ltr: true },
              { name: "contactEmail", label: H.email, type: "email", initial: house.contactEmail },
              { name: "contactPhone", label: H.phone, initial: house.contactPhone, ltr: true },
            ]}
          />
        </Panel>
        <Panel title={H.limits} id="house-limits">
          <SettingsEditor locale={locale} url={`${apiBase}/settings`} historyUrl={`${apiBase}/settings/history`} groups={["limits"]} />
        </Panel>
      </div>
      <Panel title={H.commission} id="house-commission">
        <CommissionTable rows={commission} t={t} locale={locale} />
        <QuickForm locale={locale} path={`/api/v1/admin/pricing/houses/${encodeURIComponent(houseSlug)}/commission`} submitLabel={t.adm.save} fields={commissionFields(t)} transform={commissionBody} testId="house-commission" />
      </Panel>
      <Panel title={H.permissions} id="house-permissions">
        <div className="f-tablewrap">
          <table className="f-table">
            <thead>
              <tr>
                <th scope="col">
                  <span className="f-visually-hidden">{H.permissions}</span>
                </th>
                {HOUSE_ROLES.map((r) => (
                  <th key={r} scope="col">
                    {t.roles[r]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {PERMISSIONS.map((p) => (
                <tr key={p}>
                  <th scope="row">
                    <bdi>{p}</bdi>
                  </th>
                  {HOUSE_ROLES.map((r) => (
                    <td key={r}>{ROLE_PERMISSIONS[r].includes(p) ? "✓" : ""}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      <Panel title={H.history} id="house-history">
        <ul className="f-list">
          {history.items.map((e) => (
            <li key={e.id}>
              <bdi>{e.action}</bdi>
              <span>
                {e.actor?.name ?? "—"} · {new Date(e.occurredAt).toLocaleString(locale === "he" ? "he-IL" : "en-GB")}
              </span>
            </li>
          ))}
        </ul>
      </Panel>
      <Panel title={a.auctionsTitle} id="auctions">
        {auctions.items.length ? <AuctionsTable items={auctions.items} locale={locale} t={t} houseSlug={houseSlug} readOnlyLinks /> : <Notice>{t.auctions.emptyTitle}</Notice>}
      </Panel>
    </div>
  );
}
