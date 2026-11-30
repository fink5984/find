import "@fontsource-variable/noto-sans-hebrew";
import "@find/ui/tokens.css";
import "@find/ui/components.css";
import "@find/ui/workspace.css";
import "@find/ui/live.css";
import "../globals.css";

import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { BRAND } from "@find/config";
import { SearchForm, SiteFooter } from "@find/ui";
import { AccountActions } from "@/components/AccountActions";
import { Header } from "@/components/Header";
import { getMe } from "@/lib/session";
import { api } from "@/lib/api";
import { LocaleLink, LocaleSwitcher } from "@/components/LocaleSwitcher";
import { LOCALE_META, LOCALES, otherLocale } from "@/i18n/config";
import { resolveLocale } from "@/lib/page";
import { routes } from "@/lib/routes";

/**
 * Catalogue pages render per request: they show live data (status now, bids later) read from
 * the API. Caching/ISR is a deliberate later optimisation (see docs/IMPLEMENTATION_STATUS.md).
 */
export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale, t } = await resolveLocale(params);
  return {
    title: { default: `${BRAND.name} — ${t.home.title}`, template: `%s · ${BRAND.name}` },
    description: t.meta.description,
    alternates: { languages: Object.fromEntries(LOCALES.map((l) => [LOCALE_META[l].intl, `/${l}`])) },
    openGraph: { siteName: BRAND.name, locale: LOCALE_META[locale].intl.replace("-", "_") },
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#203951",
};

export default async function LocaleLayout({ children, params }: { children: ReactNode; params: Promise<{ locale: string }> }) {
  const { locale, t } = await resolveLocale(params);
  const other = otherLocale(locale);
  // The header reflects the session; if the API is unreachable the page still renders as a visitor.
  const me = await getMe().catch(() => null);
  // Phase 04.5 runtime-editable site settings (contact details, legal links); optional.
  const site = await api.siteConfig().catch(() => null);

  return (
    <html lang={locale} dir={LOCALE_META[locale].dir}>
      <body>
        <a className="f-skip-link" href="#main">
          {t.a11y.skipToContent}
        </a>
        <Header
          homeHref={routes.home(locale)}
          homeLabel={`${BRAND.name} — ${t.a11y.homeLabel}`}
          navLabel={t.a11y.mainNav}
          nav={[
            { href: routes.home(locale), label: t.nav.home },
            { href: `/${locale}/lots`, label: t.nav.lots },
            { href: `/${locale}/auctions`, label: t.nav.auctions },
            { href: routes.houses(locale), label: t.nav.houses },
            { href: routes.live(locale), label: t.live.nav },
          ]}
          search={<SearchForm action={`/${locale}/lots`} label={t.header.searchLabel} placeholder={t.header.searchPlaceholder} submitLabel={t.header.searchSubmit} />}
          actions={
            <>
              <Suspense fallback={<LocaleLink href={`/${other}`} label={t.header.switchTo} ariaLabel={t.header.switchToLabel} targetLang={other} />}>
                <LocaleSwitcher target={other} label={t.header.switchTo} ariaLabel={t.header.switchToLabel} targetLang={other} />
              </Suspense>
              <AccountActions me={me} locale={locale} t={t} />
            </>
          }
        />
        <main id="main" className="f-main" tabIndex={-1}>
          <div className="f-wrap">{children}</div>
        </main>
        <SiteFooter
          tagline={
            <>
              <bdi>
                {BRAND.wordmark}
                {BRAND.wordmarkAccent}
              </bdi>{" "}
              | {t.footer.tagline}
            </>
          }
          note={
            <>
              {t.footer.note}
              {site?.contactEmail || site?.contactPhone ? (
                <>
                  {" "}
                  · <bdi>{[site.contactEmail, site.contactPhone].filter(Boolean).join(" · ")}</bdi>
                </>
              ) : null}
            </>
          }
          navLabel={t.a11y.footerNav}
          links={[
            { href: `/${locale}/auctions`, label: t.nav.auctions },
            { href: routes.houses(locale), label: t.nav.houses },
            ...(site?.termsUrl ? [{ href: site.termsUrl, label: t.footer.terms }] : []),
            ...(site?.privacyUrl ? [{ href: site.privacyUrl, label: t.footer.privacy }] : []),
          ]}
          linkAs={Link}
        />
      </body>
    </html>
  );
}
