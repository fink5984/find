import type { Metadata } from "next";
import type { NotificationPreferencesDto } from "@find/contracts";
import { PageHead } from "@find/ui";
import { DeactivatePanel, SecurityPanel } from "@/components/account/AccountPanels";
import { NotificationPreferencesForm } from "@/components/account/FollowSearchPanels";
import { TwoFactorPanel } from "@/components/account/TwoFactorPanel";
import { authedGet } from "@/lib/api";
import { resolveLocale, type LocaleParams } from "@/lib/page";
import { accountRoutes } from "@/lib/routes";
import { requireMe } from "@/lib/session";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.me.settings.title, robots: { index: false } };
}

/** Account settings: notification preferences, password and sessions, deactivation. */
export default async function AccountSettingsPage({ params }: { params: LocaleParams }) {
  const { locale, t } = await resolveLocale(params);
  const me = await requireMe(locale, accountRoutes.settings(locale));
  const prefs = await authedGet<NotificationPreferencesDto>("/me/notification-preferences");
  return (
    <>
      <PageHead title={t.me.settings.title} />
      <div className="f-stack" style={{ marginBlockEnd: 40 }}>
        <NotificationPreferencesForm locale={locale} initial={prefs} />
        <TwoFactorPanel locale={locale} enabled={!!me.twoFactorEnabled} required={!!me.mfaRequired} />
        <SecurityPanel locale={locale} />
        <DeactivatePanel locale={locale} />
      </div>
    </>
  );
}
