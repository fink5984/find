import type { Metadata } from "next";
import Link from "next/link";
import type { HouseDashboardDto, IncrementScheduleDto, ManageHouseDto } from "@find/contracts";
import { PageHead, Panel } from "@find/ui";
import { QuickForm, SettingsEditor, UploadButton } from "@/components/admin/AdminKit";
import { ScheduleEditor } from "@/components/manage/BiddingAdmin";
import { HouseSettingsForm } from "@/components/manage/TeamManager";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";
import { ws } from "@/lib/routes";

type Params = Promise<{ locale: string; houseSlug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.settings.title, robots: { index: false } };
}

/**
 * Grouped house settings: profile & branding, defaults (auction, bidding, bidders, live,
 * notifications; platform limits read-only), bid increments, team & security. Every value is
 * persisted through the typed settings API and consumed by the business logic.
 */
export default async function SettingsPage({ params }: { params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { houseSlug } = await params;
  const base = `/manage/houses/${encodeURIComponent(houseSlug)}`;
  const [house, dash, schedules] = await Promise.all([
    authedGetOrNotFound<ManageHouseDto>(`${base}/settings`),
    authedGetOrNotFound<HouseDashboardDto>(`${base}/dashboard`),
    authedGetOrNotFound<IncrementScheduleDto[]>(`${base}/increment-schedules`).catch(() => [] as IncrementScheduleDto[]),
  ]);
  const can = (p: string) => dash.permissions.includes(p as never) && dash.house.status === "ACTIVE";
  const W = t.adm.ws;
  const H = t.adm.houses;
  const api = `/api/v1${base}`;
  return (
    <div className="f-stack" data-testid="house-settings">
      <PageHead title={t.settings.title} subtitle={t.adm.settings.houseLead} />
      <nav className="f-inline" aria-label={t.settings.title}>
        <a href="#profile">{W.settingsProfile}</a>
        <a href="#defaults">{W.settingsDefaults}</a>
        <a href="#schedules">{W.schedules}</a>
        <a href="#security">{W.security}</a>
      </nav>
      <section id="profile" className="f-stack">
        <h2>{W.settingsProfile}</h2>
        <HouseSettingsForm locale={locale} houseSlug={houseSlug} house={house} canEdit={can("house.settings")} />
        {can("house.settings") ? (
          <Panel title={H.profile}>
            <div className="f-inline">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {house.logo ? <img src={house.logo.url} alt={H.logo} style={{ blockSize: 48 }} /> : null}
              <UploadButton locale={locale} label={`${t.adm.upload} · ${H.logo}`} path={`${api}/settings/logo`} />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {house.cover ? <img src={house.cover.url} alt={H.cover} style={{ blockSize: 48 }} /> : null}
              <UploadButton locale={locale} label={`${t.adm.upload} · ${H.cover}`} path={`${api}/settings/cover`} />
            </div>
            <QuickForm
              locale={locale}
              method="PATCH"
              path={`${api}/settings`}
              submitLabel={t.adm.save}
              testId="house-contact"
              transform={(v) => ({ addressLine: v.addressLine || null, postalCode: v.postalCode || null, contactEmail: v.contactEmail || null, contactPhone: v.contactPhone || null })}
              fields={[
                { name: "addressLine", label: H.address, initial: house.addressLine },
                { name: "postalCode", label: H.postal, initial: house.postalCode, ltr: true },
                { name: "contactEmail", label: H.email, type: "email", initial: house.contactEmail },
                { name: "contactPhone", label: H.phone, initial: house.contactPhone, ltr: true },
              ]}
            />
          </Panel>
        ) : null}
      </section>
      <section id="defaults" className="f-stack">
        <h2>{W.settingsDefaults}</h2>
        <SettingsEditor locale={locale} url={`${api}/config`} historyUrl={dash.permissions.includes("audit.view") ? `${api}/config/history` : undefined} refs={{ incrementSchedule: schedules.map((s) => ({ value: s.id, label: s.name })) }} />
      </section>
      <section id="schedules">
        <ScheduleEditor locale={locale} houseSlug={houseSlug} canEdit={can("auction.rules")} canSetDefault={can("auction.rules")} />
      </section>
      <section id="security" className="f-stack">
        <h2>{W.security}</h2>
        <div className="f-inline">
          {dash.permissions.includes("team.view") ? <Link href={ws.section(locale, houseSlug, "team")}>{t.ws.nav.team}</Link> : null}
          {dash.permissions.includes("audit.view") ? <Link href={ws.section(locale, houseSlug, "activity")}>{t.ws.nav.activity}</Link> : null}
          <Link href={`/${locale}/account`}>{t.adm.menu.account}</Link>
        </div>
      </section>
    </div>
  );
}
