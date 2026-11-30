import type { Metadata } from "next";
import { PageHead } from "@find/ui";
import { ProfilePanel } from "@/components/account/AccountPanels";
import { resolveLocale, type LocaleParams } from "@/lib/page";
import { accountRoutes } from "@/lib/routes";
import { requireMe } from "@/lib/session";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.me.menu.profile, robots: { index: false } };
}

export default async function ProfilePage({ params }: { params: LocaleParams }) {
  const { locale, t } = await resolveLocale(params);
  const me = await requireMe(locale, accountRoutes.profile(locale));
  return (
    <>
      <PageHead title={t.me.menu.profile} subtitle={<bdi>{me.email}</bdi>} />
      <div style={{ maxInlineSize: 640 }}>
        <ProfilePanel me={me} locale={locale} />
      </div>
    </>
  );
}
