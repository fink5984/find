import type { Metadata } from "next";
import type { FollowedHouseDto } from "@find/contracts";
import { PageHead } from "@find/ui";
import { FollowingList } from "@/components/account/FollowSearchPanels";
import { authedGet } from "@/lib/api";
import { resolveLocale, type LocaleParams } from "@/lib/page";
import { accountRoutes } from "@/lib/routes";
import { requireMe } from "@/lib/session";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.me.following.title, robots: { index: false } };
}

export default async function FollowingPage({ params }: { params: LocaleParams }) {
  const { locale, t } = await resolveLocale(params);
  await requireMe(locale, accountRoutes.following(locale));
  const items = await authedGet<FollowedHouseDto[]>("/me/following");
  return (
    <>
      <PageHead title={t.me.following.title} subtitle={t.me.following.lead} />
      <FollowingList locale={locale} items={items} />
    </>
  );
}
