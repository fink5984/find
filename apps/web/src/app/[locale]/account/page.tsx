import type { Metadata } from "next";
import Link from "next/link";
import type { MyRegistrationDto } from "@find/contracts";
import { Badge, Breadcrumbs, buttonClass, Notice, PageHead, Panel } from "@find/ui";
import { DeactivatePanel, MyRegistrations, ProfilePanel, SecurityPanel } from "@/components/account/AccountPanels";
import { authedGet } from "@/lib/api";
import { resolveLocale, type LocaleParams, type SearchParamsPromise } from "@/lib/page";
import { requireMe } from "@/lib/session";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.account.title, robots: { index: false } };
}

export default async function AccountPage({ params, searchParams }: { params: LocaleParams; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  const me = await requireMe(locale, `/${locale}/account`);
  const sp = await searchParams;
  const registrations = await authedGet<MyRegistrationDto[]>("/me/registrations");

  return (
    <>
      <Breadcrumbs label={t.a11y.breadcrumbs} linkAs={Link} items={[{ label: t.nav.home, href: `/${locale}` }, { label: t.account.title }]} />
      <PageHead title={t.account.title} subtitle={<bdi>{me.email}</bdi>} action={me.emailVerified ? <Badge tone="positive">{t.account.verified}</Badge> : <Badge tone="negative">{t.account.unverified}</Badge>} />
      {sp.verified ? <Notice tone="success">{t.auth.verifiedNotice}</Notice> : null}
      <div className="f-split" style={{ marginBlock: "16px 40px" }}>
        <div className="f-stack">
          <ProfilePanel me={me} locale={locale} />
          <Panel title={t.account.registrations} id="regs-title">
            <MyRegistrations items={registrations} locale={locale} />
          </Panel>
        </div>
        <div className="f-stack">
          {me.memberships.length || me.platformRole === "SUPER_ADMIN" ? (
            <Panel title={t.account.workspaces} id="ws-title">
              <ul className="f-list">
                {me.memberships.map((m) => (
                  <li key={m.house.slug}>
                    <div>
                      <strong>{m.house.name}</strong>
                      <div className="f-meta">{t.roles[m.role]}</div>
                    </div>
                    <Link className={buttonClass({ size: "sm", variant: "outline" })} href={`/${locale}/manage/${m.house.slug}`}>
                      {t.account.openWorkspace}
                    </Link>
                  </li>
                ))}
                {me.platformRole === "SUPER_ADMIN" ? (
                  <li>
                    <strong>{t.account.platformAdmin}</strong>
                    <Link className={buttonClass({ size: "sm", variant: "outline" })} href={`/${locale}/admin`}>
                      {t.account.openWorkspace}
                    </Link>
                  </li>
                ) : null}
              </ul>
            </Panel>
          ) : null}
          <SecurityPanel locale={locale} />
          <DeactivatePanel locale={locale} />
        </div>
      </div>
    </>
  );
}
