import type { Metadata } from "next";
import Link from "next/link";
import { Eyebrow, Notice } from "@find/ui";
import { RegisterForm } from "@/components/auth/AuthForms";
import { api } from "@/lib/api";
import { resolveLocale, type LocaleParams, type SearchParamsPromise } from "@/lib/page";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.auth.registerTitle, robots: { index: false } };
}

export default async function RegisterPage({ params, searchParams }: { params: LocaleParams; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  const sp = await searchParams;
  const next = typeof sp.next === "string" ? sp.next : undefined;
  const email = typeof sp.email === "string" ? sp.email.slice(0, 254) : undefined;
  const site = await api.siteConfig().catch(() => null);
  return (
    <section className="f-auth" aria-labelledby="auth-title">
      <Eyebrow>{t.account.title}</Eyebrow>
      <h1 id="auth-title">{t.auth.registerTitle}</h1>
      <p className="f-auth__lead">{t.auth.registerLead}</p>
      {site && !site.registrationOpen ? <Notice tone="info">{t.codes.REGISTRATION_CLOSED ?? t.codes.generic}</Notice> : null}
      <RegisterForm locale={locale} next={next} defaultEmail={email} />
      <p className="f-auth__alt">
        {t.auth.haveAccount} <Link href={`/${locale}/login${next ? `?next=${encodeURIComponent(next)}` : ""}`}>{t.auth.signIn}</Link>
      </p>
    </section>
  );
}
