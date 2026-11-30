import type { Metadata } from "next";
import { Eyebrow } from "@find/ui";
import { ResetForm } from "@/components/auth/AuthForms";
import { resolveLocale, type LocaleParams, type SearchParamsPromise } from "@/lib/page";

export async function generateMetadata({ params }: { params: LocaleParams }): Promise<Metadata> {
  const { t } = await resolveLocale(params);
  return { title: t.auth.resetTitle, robots: { index: false }, referrer: "no-referrer" };
}

export default async function ResetPage({ params, searchParams }: { params: LocaleParams; searchParams: SearchParamsPromise }) {
  const { locale, t } = await resolveLocale(params);
  const sp = await searchParams;
  // The auth library redirects here with ?token=… (or ?error=INVALID_TOKEN).
  const token = typeof sp.token === "string" && /^[A-Za-z0-9_-]{10,200}$/.test(sp.token) && !sp.error ? sp.token : null;
  return (
    <section className="f-auth" aria-labelledby="auth-title">
      <Eyebrow>{t.account.title}</Eyebrow>
      <h1 id="auth-title">{t.auth.resetTitle}</h1>
      <ResetForm locale={locale} token={token} />
    </section>
  );
}
