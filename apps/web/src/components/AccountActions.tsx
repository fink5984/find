import Link from "next/link";
import type { MeDto } from "@find/contracts";
import { buttonClass, Icon } from "@find/ui";
import type { Dictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";

/** Header account area: sign-in/join for visitors; account chip and workspace links for users. */
export function AccountActions({ me, locale, t }: { me: MeDto | null; locale: Locale; t: Dictionary }) {
  if (!me) {
    return (
      <>
        <Link href={`/${locale}/login`} className={buttonClass({ variant: "outline", size: "sm" })} data-testid="sign-in-link">
          <Icon name="user" size={16} />
          {t.auth.signIn}
        </Link>
        <Link href={`/${locale}/register`} className={buttonClass({ size: "sm" })}>
          {t.auth.register}
        </Link>
      </>
    );
  }
  const initial = (me.name.trim()[0] ?? me.email[0] ?? "?").toUpperCase();
  return (
    <>
      {me.platformRole === "SUPER_ADMIN" ? (
        <Link href={`/${locale}/admin`} className={buttonClass({ variant: "soft", size: "sm" })}>
          {t.account.platformAdmin}
        </Link>
      ) : null}
      {me.memberships.length ? (
        <Link href={`/${locale}/manage`} className={buttonClass({ variant: "soft", size: "sm" })} data-testid="workspace-link">
          {t.ws.workspace}
        </Link>
      ) : null}
      <Link href={`/${locale}/account`} className="f-userchip" data-testid="account-chip" aria-label={t.account.title}>
        <span className="f-userchip__avatar" aria-hidden="true">
          {initial}
        </span>
        <span className="f-userchip__name">{me.name}</span>
      </Link>
    </>
  );
}
