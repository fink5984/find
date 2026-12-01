"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { NotificationCountDto, NotificationDto, PageDto } from "@find/contracts";
import { Icon } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { formatMoney } from "@/i18n/format";
import { api } from "@/lib/client-api";
import { accountRoutes, routes } from "@/lib/routes";

const POLL_MS = 30_000;

/** Text + link of a notification (shared by the bell and the notification centre). */
export function notificationView(n: NotificationDto, locale: Locale): { text: string; href: string | null } {
  const t = getDictionary(locale).me.notifications;
  const d = n.data;
  const text = t.text[n.type]({ amount: d.amount ? formatMoney(d.amount, locale) : undefined, lotNumber: d.lotNumber, auctionTitle: d.auctionTitle, houseName: d.houseName, searchName: d.searchName, matchCount: d.matchCount });
  const g = n.target;
  const href = !g.available
    ? null
    : g.houseSlug && g.auctionSlug && g.lotNumber
      ? routes.lot(locale, g.houseSlug, g.auctionSlug, g.lotNumber)
      : g.houseSlug && g.auctionSlug
        ? routes.auction(locale, g.houseSlug, g.auctionSlug)
        : n.type === "SAVED_SEARCH_MATCH"
          ? accountRoutes.searches(locale)
          : g.houseSlug
            ? routes.house(locale, g.houseSlug)
            : null;
  return { text, href };
}

/** Header notification centre: unread count (polled), latest items, mark read, link to all. */
export function NotificationBell({ locale }: { locale: Locale }) {
  const t = getDictionary(locale).me;
  const [count, setCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationDto[] | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const pathname = usePathname();

  const refresh = useCallback(async () => {
    try {
      const r = await api.get<NotificationCountDto>("/api/v1/me/notifications/count");
      setCount(r.unread);
    } catch {
      /* keep the last known count */
    }
  }, []);

  useEffect(() => {
    const first = window.setTimeout(() => void refresh(), 0);
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, POLL_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [refresh]);

  const [menuPath, setMenuPath] = useState(pathname);
  if (menuPath !== pathname) {
    setMenuPath(pathname);
    setOpen(false);
  }
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api
      .get<PageDto<NotificationDto>>("/api/v1/me/notifications?pageSize=6")
      .then((r) => {
        if (!cancelled) setItems(r.items);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      cancelled = true;
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const markRead = async (id: string) => {
    await api.post(`/api/v1/me/notifications/${id}/read`, {}).catch(() => undefined);
    setItems((cur) => cur?.map((n) => (n.id === id ? { ...n, readAt: new Date().toISOString() } : n)) ?? null);
    void refresh();
  };

  return (
    <div className="f-menu f-bell" ref={ref}>
      <button type="button" className="f-bell__btn" aria-haspopup="true" aria-expanded={open} aria-controls="bell-panel" aria-label={count ? `${t.bell.label} — ${t.bell.unread(count)}` : t.bell.label} onClick={() => setOpen((v) => !v)} data-testid="notification-bell">
        <Icon name="bell" size={20} />
        {count ? (
          <span className="f-bell__count" aria-hidden="true" data-testid="notification-count">
            {count > 99 ? "99+" : count}
          </span>
        ) : null}
      </button>
      {open ? (
        <div id="bell-panel" className="f-menu__panel f-bell__panel" data-testid="notification-panel">
          {items === null ? null : items.length === 0 ? (
            <p className="f-meta" style={{ padding: 12 }}>
              {t.bell.empty}
            </p>
          ) : (
            <ul className="f-notes">
              {items.map((n) => {
                const v = notificationView(n, locale);
                return (
                  <li key={n.id} data-unread={!n.readAt}>
                    {v.href ? (
                      <Link href={v.href} onClick={() => void markRead(n.id)}>
                        {v.text}
                      </Link>
                    ) : (
                      <span>{v.text}</span>
                    )}
                    <small>{new Date(n.createdAt).toLocaleString(locale === "he" ? "he-IL" : "en-GB", { dateStyle: "short", timeStyle: "short" })}</small>
                  </li>
                );
              })}
            </ul>
          )}
          <Link href={accountRoutes.notifications(locale)} className="f-menu__item f-menu__item--strong">
            {t.bell.seeAll}
          </Link>
        </div>
      ) : null}
    </div>
  );
}
