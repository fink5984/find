import type { MeDto } from "@find/contracts";
import type { Dictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { AccountMenu } from "./AccountMenu";
import { NotificationBell } from "./account/NotificationBell";
import { SignInLinks } from "./SignInLinks";

/**
 * Public header account area: sign-in/join for visitors (returning to the current page after
 * sign-in); notifications and the personal account menu for users. Management is offered as one
 * entry in that menu, never as workspace links in the public header.
 */
export function AccountActions({ me, locale, t, managementUrl }: { me: MeDto | null; locale: Locale; t: Dictionary; managementUrl: string | null }) {
  if (!me) return <SignInLinks locale={locale} signIn={t.auth.signIn} register={t.auth.register} />;
  return (
    <>
      <NotificationBell locale={locale} />
      <AccountMenu me={me} locale={locale} managementUrl={managementUrl} />
    </>
  );
}
