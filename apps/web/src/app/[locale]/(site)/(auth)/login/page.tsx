import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Eyebrow } from "@find/ui";
import { LoginForm, safeNext } from "@/components/auth/AuthForms";
import { resolveLocale, type LocaleParams, type SearchParamsPromise } from "@/lib/page";
import { getMe } from "@/lib/session";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.auth.signInTitle, robots: { index: false } };
}

export default async function LoginPage({ params, searchParams }: { params: LocaleParams; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  const sp = await searchParams;
  const next = typeof sp.next === "string" ? sp.next : undefined;
  if (await getMe().catch(() => null)) redirect(safeNext(next, locale));
  return (
    <section className="f-auth" aria-labelledby="auth-title">
      <Eyebrow>{t.account.title}</Eyebrow>
      <h1 id="auth-title">{t.auth.signInTitle}</h1>
      <p className="f-auth__lead">{t.auth.signInLead}</p>
      <LoginForm locale={locale} next={next} notice={sp.verified ? t.auth.verifiedNotice : undefined} />
      <p className="f-auth__alt">
        {t.auth.noAccount} <Link href={`/${locale}/register${next ? `?next=${encodeURIComponent(next)}` : ""}`}>{t.auth.register}</Link>
      </p>
    </section>
  );
}
