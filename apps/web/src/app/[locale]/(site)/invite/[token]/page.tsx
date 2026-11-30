import type { Metadata } from "next";
import Link from "next/link";
import type { InvitationPreviewDto } from "@find/contracts";
import { buttonClass, Eyebrow, Notice } from "@find/ui";
import { InviteAccept } from "@/components/account/InviteAccept";
import { authedGetOrNotFound } from "@/lib/api";
import { resolveLocale } from "@/lib/page";
import { getMe } from "@/lib/session";

type Params = Promise<{ locale: string; token: string }>;

export const metadata: Metadata = { robots: { index: false }, referrer: "no-referrer" };

export default async function InvitePage({ params }: { params: Params }) {
  const { locale, t } = await resolveLocale(params);
  const { token } = await params;
  const invitation = await authedGetOrNotFound<InvitationPreviewDto>(`/invitations/${encodeURIComponent(token)}`);
  const me = await getMe();
  const here = `/${locale}/invite/${token}`;
  const role = t.roles[invitation.role];

  return (
    <section className="f-auth" aria-labelledby="invite-title">
      <Eyebrow>{invitation.house.name}</Eyebrow>
      <h1 id="invite-title">{t.invite.title}</h1>
      <p className="f-auth__lead">{t.invite.body(invitation.house.name, role)}</p>
      <p className="f-muted" style={{ marginBlockEnd: 18 }}>
        {t.invite.forEmail(invitation.email)}
      </p>
      {invitation.status !== "PENDING" ? (
        <Notice tone="warning">{t.invite.status[invitation.status]}</Notice>
      ) : !me ? (
        <div className="f-stack">
          <Notice>{t.invite.signInToAccept}</Notice>
          <Link className={buttonClass({ block: true })} href={`/${locale}/register?next=${encodeURIComponent(here)}&email=${encodeURIComponent(invitation.email)}`}>
            {t.auth.register}
          </Link>
          <Link className={buttonClass({ block: true, variant: "outline" })} href={`/${locale}/login?next=${encodeURIComponent(here)}`}>
            {t.auth.signIn}
          </Link>
        </div>
      ) : me.email.toLowerCase() !== invitation.email ? (
        <Notice tone="error">{t.invite.mismatch}</Notice>
      ) : (
        <InviteAccept locale={locale} token={token} />
      )}
    </section>
  );
}
