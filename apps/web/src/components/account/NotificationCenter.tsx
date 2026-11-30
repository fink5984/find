"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { NotificationDto } from "@find/contracts";
import { Badge, Button, EmptyState } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { api } from "@/lib/client-api";
import { notificationView } from "./NotificationBell";

export function NotificationCenter({ locale, items: initial }: { locale: Locale; items: NotificationDto[] }) {
  const t = getDictionary(locale).me.notifications;
  const router = useRouter();
  const [items, setItems] = useState(initial);
  const [busy, setBusy] = useState(false);
  const read = async (id: string) => {
    await api.post(`/api/v1/me/notifications/${id}/read`, {}).catch(() => undefined);
    setItems((cur) => cur.map((n) => (n.id === id ? { ...n, readAt: new Date().toISOString() } : n)));
  };
  if (!items.length) return <EmptyState title={t.empty} />;
  return (
    <>
      <div style={{ display: "flex", justifyContent: "flex-end", marginBlockEnd: 8 }}>
        <Button
          variant="outline"
          size="sm"
          disabled={busy || items.every((n) => n.readAt)}
          data-testid="mark-all-read"
          onClick={async () => {
            setBusy(true);
            await api.post("/api/v1/me/notifications/read-all", {}).catch(() => undefined);
            setItems((cur) => cur.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })));
            setBusy(false);
            router.refresh();
          }}
        >
          {t.markAll}
        </Button>
      </div>
      <ul className="f-notes" data-testid="notification-list">
        {items.map((n) => {
          const v = notificationView(n, locale);
          return (
            <li key={n.id} data-unread={!n.readAt} data-type={n.type}>
              <div style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between" }}>
                {v.href ? (
                  <Link href={v.href} onClick={() => void read(n.id)}>
                    {v.text}
                  </Link>
                ) : (
                  <span>{v.text}</span>
                )}
                {!n.readAt ? (
                  <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <Badge tone="brand">{t.new}</Badge>
                    <Button variant="soft" size="sm" onClick={() => void read(n.id)} data-testid="mark-read">
                      {t.markRead}
                    </Button>
                  </span>
                ) : null}
              </div>
              {!n.target.available ? <small>{t.unavailable}</small> : null}
              {n.data.message ? <small style={{ whiteSpace: "pre-line" }}>{n.data.message}</small> : null}
              <small>{new Date(n.createdAt).toLocaleString(locale === "he" ? "he-IL" : "en-GB", { dateStyle: "medium", timeStyle: "short" })}</small>
            </li>
          );
        })}
      </ul>
    </>
  );
}
