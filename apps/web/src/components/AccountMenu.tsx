"use client";

/**
 * Header account menu (Phase 04.5): personal account, workspace switcher, platform
 * administration (super admins only) and sign-out. Visibility is cosmetic — every route and API
 * call is authorised server-side.
 */
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { MeDto } from "@find/contracts";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { api } from "@/lib/client-api";

export function AccountMenu({ me, locale }: { me: MeDto; locale: Locale }) {
  // Dictionaries contain functions, which cannot cross the server/client boundary: load it here.
  const t = getDictionary(locale);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => setOpen(false), [pathname]);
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
  const M = t.adm.menu;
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
          <Link href={`/${locale}/account`} className="f-menu__item">
            {M.account}
          </Link>
          {me.memberships.length ? (
            <>
              <div className="f-menu__label">{M.workspaces}</div>
              {me.memberships.map((m) => (
                <Link key={m.house.slug} href={`/${locale}/manage/${m.house.slug}`} className="f-menu__item" data-testid={`switch-${m.house.slug}`}>
                  {m.house.name} <span className="f-meta">· {t.roles[m.role]}</span>
                </Link>
              ))}
            </>
          ) : null}
          {me.platformRole === "SUPER_ADMIN" ? (
            <Link href={`/${locale}/admin`} className="f-menu__item" data-testid="admin-link">
              {M.admin}
            </Link>
          ) : null}
          <button
            type="button"
            className="f-menu__item"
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
