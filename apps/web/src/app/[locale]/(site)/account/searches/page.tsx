import type { Metadata } from "next";
import type { SavedSearchDto } from "@find/contracts";
import { PageHead } from "@find/ui";
import { SavedSearchList } from "@/components/account/FollowSearchPanels";
import { authedGet } from "@/lib/api";
import { resolveLocale, type LocaleParams } from "@/lib/page";
import { accountRoutes } from "@/lib/routes";
import { requireMe } from "@/lib/session";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.me.searches.title, robots: { index: false } };
}

export default async function SavedSearchesPage({ params }: { params: LocaleParams }) {
  const { locale, t } = await resolveLocale(params);
  await requireMe(locale, accountRoutes.searches(locale));
  const items = await authedGet<SavedSearchDto[]>("/me/saved-searches");
  return (
    <>
      <PageHead title={t.me.searches.title} subtitle={t.me.searches.lead} />
      <SavedSearchList locale={locale} items={items} />
    </>
  );
}
