import "@fontsource-variable/noto-sans-hebrew";
import "@find/ui/tokens.css";
import "@find/ui/components.css";
import "@find/ui/catalog.css";
import "@find/ui/workspace.css";
import "@find/ui/live.css";
import "@find/ui/management.css";
import "../globals.css";

import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { BRAND } from "@find/config";
import { LOCALE_META, LOCALES } from "@/i18n/config";
import { resolveLocale } from "@/lib/page";

/**
 * Root document for both independent interfaces (Phase 04.6): it only sets the language,
 * direction and shared design tokens. The public marketplace chrome lives in `(site)/layout.tsx`,
 * the management system chrome in `management/layout.tsx`; neither renders the other's header,
 * navigation or footer.
 *
 * Catalogue pages render per request: they show live data read from the API.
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
  const { locale } = await resolveLocale(params);
  return (
    <html lang={locale} dir={LOCALE_META[locale].dir}>
      <body>{children}</body>
    </html>
  );
}
