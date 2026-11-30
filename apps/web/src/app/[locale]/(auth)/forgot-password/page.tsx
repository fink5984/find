import type { Metadata } from "next";
import Link from "next/link";
import { Eyebrow } from "@find/ui";
import { ForgotForm } from "@/components/auth/AuthForms";
import { resolveLocale, type LocaleParams } from "@/lib/page";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.auth.forgotTitle, robots: { index: false } };
}

export default async function ForgotPage({ params }: { params: LocaleParams }) {
  const { locale, t } = await resolveLocale(params);
  return (
    <section className="f-auth" aria-labelledby="auth-title">
      <Eyebrow>{t.account.title}</Eyebrow>
      <h1 id="auth-title">{t.auth.forgotTitle}</h1>
      <p className="f-auth__lead">{t.auth.forgotLead}</p>
      <ForgotForm locale={locale} />
      <p className="f-auth__alt">
        <Link href={`/${locale}/login`}>{t.auth.backToSignIn}</Link>
      </p>
    </section>
  );
}
