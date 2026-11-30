import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { BRAND } from "@find/config";
import { SearchForm, SiteFooter } from "@find/ui";
import { AccountActions } from "@/components/AccountActions";
import { FavoritesNotice, FavoritesProvider } from "@/components/favorites";
import { Header } from "@/components/Header";
import { LocaleLink, LocaleSwitcher } from "@/components/LocaleSwitcher";
import { otherLocale } from "@/i18n/config";
import { api } from "@/lib/api";
import { resolveLocale } from "@/lib/page";
import { routes } from "@/lib/routes";
import { getMe } from "@/lib/session";
import { managementEntryUrl } from "@/lib/urls";

/**
 * Public marketplace chrome (Phase 04.6): header, navigation, search, account menu and footer.
 * Every signed-in user — whatever their staff roles — uses this site as a buyer; management is a
 * separate interface reached from the account menu ("Management system", new tab).
 */
export default async function SiteLayout({ children, params }: { children: ReactNode; params: Promise<{ locale: string }> }) {
  const { locale, t } = await resolveLocale(params);
  const other = otherLocale(locale);
  // The header reflects the session; if the API is unreachable the page still renders as a visitor.
  const me = await getMe().catch(() => null);
  // Runtime-editable site settings (contact details, legal links); optional.
  const site = await api.siteConfig().catch(() => null);
  const hasManagement = !!me && (me.memberships.length > 0 || me.platformRole === "SUPER_ADMIN");

  return (
    <>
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
            <AccountActions me={me} locale={locale} t={t} managementUrl={hasManagement ? managementEntryUrl(locale) : null} />
          </>
        }
      />
      <FavoritesProvider signedIn={!!me} locale={locale}>
        <main id="main" className="f-main" tabIndex={-1}>
          <div className="f-wrap">
            <FavoritesNotice />
            {children}
          </div>
        </main>
      </FavoritesProvider>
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
    </>
  );
}
