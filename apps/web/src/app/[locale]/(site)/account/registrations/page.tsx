import type { Metadata } from "next";
import type { MyRegistrationDto } from "@find/contracts";
import { PageHead } from "@find/ui";
import { MyRegistrations } from "@/components/account/AccountPanels";
import { authedGet } from "@/lib/api";
import { resolveLocale, type LocaleParams } from "@/lib/page";
import { accountRoutes } from "@/lib/routes";
import { requireMe } from "@/lib/session";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.me.registrations.title, robots: { index: false } };
}

export default async function RegistrationsPage({ params }: { params: LocaleParams }) {
  const { locale, t } = await resolveLocale(params);
  await requireMe(locale, accountRoutes.registrations(locale));
  const items = await authedGet<MyRegistrationDto[]>("/me/registrations");
  return (
    <>
      <PageHead title={t.me.registrations.title} />
      {items.length ? <MyRegistrations items={items} locale={locale} /> : <p className="f-meta">{t.me.registrations.empty}</p>}
    </>
  );
}
