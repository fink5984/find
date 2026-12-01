"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { BRAND } from "@find/config";
import { Icon } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { api } from "@/lib/client-api";

export interface WorkspaceOption {
  key: string;
  href: string;
  /** Path prefix that identifies this workspace in the URL. */
  match: string;
  label: string;
  role: string;
}

/**
 * Management header: brand, workspace switcher (platform + houses the user belongs to), the user's
 * name and role in the current workspace, management alerts, back to the public site, sign-out.
 */
export function ManagementHeader({
  locale,
  homeHref,
  userName,
  userEmail,
  options,
  publicSiteHref,
  alertsHref,
}: {
  locale: Locale;
  homeHref: string;
  userName: string;
  userEmail: string;
  options: WorkspaceOption[];
  publicSiteHref: string;
  alertsHref: string;
}) {
  const t = getDictionary(locale);
  const pathname = usePathname() ?? "";
  const router = useRouter();
  const current = options.filter((o) => pathname === o.match || pathname.startsWith(`${o.match}/`)).sort((a, b) => b.match.length - a.match.length)[0] ?? null;
  const [open, setOpen] = useState<"ws" | "user" | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const [menuPath, setMenuPath] = useState(pathname);
  if (menuPath !== pathname) {
    setMenuPath(pathname);
    setOpen(null);
  }
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const other = locale === "he" ? "en" : "he";
  const switchLocaleHref = pathname.replace(/^\/(he|en)(?=\/|$)/, `/${other}`) || `/${other}`;

  return (
    <header className="m-top" ref={ref}>
      <Link href={homeHref} className="m-brand" aria-label={`${BRAND.name} — ${t.mg.title}`}>
        <bdi className="m-brand__mark">
          {BRAND.wordmark}
          {BRAND.wordmarkAccent}
        </bdi>
        <span className="m-brand__label">{t.mg.title}</span>
      </Link>

      <div className="m-switch">
        <button type="button" className="m-switch__btn" aria-haspopup="true" aria-expanded={open === "ws"} aria-controls="m-ws-menu" onClick={() => setOpen(open === "ws" ? null : "ws")} data-testid="workspace-switcher">
          <span className="m-switch__eyebrow">{t.mg.workspace}</span>
          <span className="m-switch__name">{current?.label ?? t.mg.chooseWorkspace}</span>
          <Icon name="down" size={16} />
        </button>
        {open === "ws" ? (
          <div id="m-ws-menu" className="f-menu__panel m-switch__panel" data-testid="workspace-menu">
            {options.map((o) => (
              <Link key={o.key} href={o.href} className="f-menu__item" aria-current={current?.key === o.key ? "true" : undefined} data-testid={`ws-${o.key}`}>
                <strong>{o.label}</strong>
                <span className="f-meta"> · {o.role}</span>
              </Link>
            ))}
          </div>
        ) : null}
      </div>

      <div className="m-top__end">
        <Link href={alertsHref} className="m-iconbtn" aria-label={t.mg.alerts} title={t.mg.alerts} data-testid="management-alerts">
          <Icon name="bell" size={19} />
        </Link>
        <a href={switchLocaleHref} className="m-iconbtn m-iconbtn--text" lang={other} hrefLang={other}>
          {other === "he" ? "עב" : "EN"}
        </a>
        <a href={publicSiteHref} className="m-backlink" data-testid="back-to-site">
          <Icon name="external" size={15} />
          <span>{t.mg.backToSite}</span>
        </a>
        <div className="f-menu">
          <button type="button" className="f-userchip" aria-haspopup="true" aria-expanded={open === "user"} aria-controls="m-user-menu" onClick={() => setOpen(open === "user" ? null : "user")} data-testid="management-user">
            <span className="f-userchip__avatar" aria-hidden="true">
              {(userName.trim()[0] ?? "?").toUpperCase()}
            </span>
            <span className="m-user">
              <span className="f-userchip__name">{userName}</span>
              {current ? <span className="m-user__role">{current.role}</span> : null}
            </span>
          </button>
          {open === "user" ? (
            <div id="m-user-menu" className="f-menu__panel">
              <div className="f-menu__who">
                <strong>{userName}</strong>
                <bdi className="f-meta">{userEmail}</bdi>
              </div>
              <a href={publicSiteHref} className="f-menu__item">
                {t.mg.backToSite}
              </a>
              <div className="f-menu__sep" role="separator" />
              <button
                type="button"
                className="f-menu__item"
                data-testid="management-sign-out"
                onClick={async () => {
                  await api.post("/api/auth/sign-out", {}).catch(() => undefined);
                  router.push(`/${locale}/login?next=${encodeURIComponent(homeHref)}`);
                  router.refresh();
                }}
              >
                {t.me.menu.logout}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}
