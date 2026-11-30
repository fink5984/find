import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Breadcrumbs, buttonClass, Notice, PageHead } from "@find/ui";
import { resolveLocale, type LocaleParams } from "@/lib/page";
import { ws } from "@/lib/routes";
import { requireMe } from "@/lib/session";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.ws.workspace, robots: { index: false } };
}

export default async function ManageIndexPage({ params }: { params: LocaleParams }) {
  const { locale, t } = await resolveLocale(params);
  const me = await requireMe(locale, ws.root(locale));
  if (me.memberships.length === 1) redirect(ws.house(locale, me.memberships[0]!.house.slug));
  return (
    <>
      <Breadcrumbs label={t.a11y.breadcrumbs} linkAs={Link} items={[{ label: t.nav.home, href: `/${locale}` }, { label: t.ws.workspace }]} />
      <PageHead title={t.ws.chooseHouse} />
      {me.memberships.length === 0 ? (
        <Notice>{t.ws.noHouses}</Notice>
      ) : (
        <ul className="f-houses">
          {me.memberships.map((m) => (
            <li key={m.house.slug} className="f-housecard">
              <div className="f-eyebrow">{t.roles[m.role]}</div>
              <h2>
                <Link href={ws.house(locale, m.house.slug)}>{m.house.name}</Link>
              </h2>
              <span className={buttonClass({ variant: "soft", size: "sm" })}>{t.account.openWorkspace}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
