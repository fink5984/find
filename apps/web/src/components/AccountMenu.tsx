"use client";

/**
 * Public-site account menu (Phase 04.6): the buyer's personal areas and sign-out. Users with a
 * management role get exactly one extra entry, "Management system", which opens the separate
 * management interface in a new tab (noopener/noreferrer). Workspaces are chosen inside the
 * management system, never listed here. Visibility is cosmetic: every route and API call is
 * authorised server-side.
 */
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { MeDto } from "@find/contracts";
import { Icon } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { api } from "@/lib/client-api";
import { accountRoutes } from "@/lib/routes";

export function AccountMenu({ me, locale, managementUrl }: { me: MeDto; locale: Locale; managementUrl: string | null }) {
  // Dictionaries contain functions, which cannot cross the server/client boundary: load it here.
  const t = getDictionary(locale);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const pathname = usePathname();
  // Close the menu on navigation (state adjusted during render, not in an effect).
  const [menuPath, setMenuPath] = useState(pathname);
  if (menuPath !== pathname) {
    setMenuPath(pathname);
    setOpen(false);
  }
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const initial = (me.name.trim()[0] ?? me.email[0] ?? "?").toUpperCase();
  const M = t.me.menu;
  const r = accountRoutes;
  const items: { href: string; label: string; testId: string }[] = [
    { href: r.overview(locale), label: M.overview, testId: "menu-account" },
    { href: r.profile(locale), label: M.profile, testId: "menu-profile" },
    { href: r.favorites(locale), label: M.favorites, testId: "menu-favorites" },
    { href: r.notifications(locale), label: M.notifications, testId: "menu-notifications" },
    { href: r.bids(locale), label: M.bids, testId: "menu-bids" },
    { href: r.wins(locale), label: M.wins, testId: "menu-wins" },
    { href: r.registrations(locale), label: M.registrations, testId: "menu-registrations" },
    { href: r.following(locale), label: M.following, testId: "menu-following" },
    { href: r.searches(locale), label: M.searches, testId: "menu-searches" },
    { href: r.settings(locale), label: M.settings, testId: "menu-settings" },
    { href: `${r.settings(locale)}#notifications`, label: M.notificationPrefs, testId: "menu-notification-prefs" },
  ];
  return (
    <div className="f-menu" ref={ref}>
      <button type="button" className="f-userchip" aria-haspopup="true" aria-expanded={open} aria-controls="account-menu" onClick={() => setOpen((v) => !v)} data-testid="account-chip" aria-label={M.open}>
        <span className="f-userchip__avatar" aria-hidden="true">
          {initial}
        </span>
        <span className="f-userchip__name">{me.name}</span>
      </button>
      {open ? (
        <div id="account-menu" className="f-menu__panel" data-testid="account-menu">
          <div className="f-menu__who">
            <strong>{me.name}</strong>
            <bdi className="f-meta">{me.email}</bdi>
          </div>
          {items.map((i) => (
            <Link key={i.testId} href={i.href} className="f-menu__item" data-testid={i.testId}>
              {i.label}
            </Link>
          ))}
          {managementUrl ? (
            <>
              <div className="f-menu__sep" role="separator" />
              <a href={managementUrl} target="_blank" rel="noopener noreferrer" className="f-menu__item f-menu__item--strong" data-testid="management-link">
                {M.management}
                <Icon name="external" size={14} />
                <span className="f-visually-hidden">{M.newTab}</span>
              </a>
            </>
          ) : null}
          <div className="f-menu__sep" role="separator" />
          <button
            type="button"
            className="f-menu__item"
            data-testid="sign-out"
            onClick={async () => {
              await api.post("/api/auth/sign-out", {}).catch(() => undefined);
              router.push(`/${locale}`);
              router.refresh();
            }}
          >
            {M.logout}
          </button>
        </div>
      ) : null}
    </div>
  );
}
