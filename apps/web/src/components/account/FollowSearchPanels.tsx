"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { NOTIFICATION_TYPES, type FollowedHouseDto, type NotificationPreferencesDto, type NotificationType, type SavedSearchCriteria, type SavedSearchDto } from "@find/contracts";
import { Button, buttonClass, EmptyState, Field, Icon, Notice } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { api, ClientApiError, errorMessage } from "@/lib/client-api";
import { routes } from "@/lib/routes";

/* ---------------------------- followed houses ---------------------------- */

export function FollowingList({ locale, items }: { locale: Locale; items: FollowedHouseDto[] }) {
  const t = getDictionary(locale).me.following;
  const router = useRouter();
  const [rows, setRows] = useState(items);
  if (!rows.length) return <EmptyState title={t.empty} />;
  return (
    <ul className="f-rows" data-testid="following-list">
      {rows.map((f) => (
        <li key={f.house.slug}>
          <span />
          <div>
            <Link href={routes.house(locale, f.house.slug)}>
              <strong>{f.house.name}</strong>
            </Link>
            <div className="f-meta">{t.upcoming(f.upcomingAuctions)}</div>
            <label className="f-checkbox">
              <input
                type="checkbox"
                checked={f.notifyNewAuctions}
                onChange={async (e) => {
                  const on = e.target.checked;
                  await api.put(`/api/v1/me/following/${f.house.slug}`, { notifyNewAuctions: on });
                  setRows((cur) => cur.map((r) => (r.house.slug === f.house.slug ? { ...r, notifyNewAuctions: on } : r)));
                }}
              />
              <span>{t.notifyNew}</span>
            </label>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              await api.del(`/api/v1/me/following/${f.house.slug}`);
              setRows((cur) => cur.filter((r) => r.house.slug !== f.house.slug));
              router.refresh();
            }}
          >
            {t.unfollow}
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** Follow / unfollow toggle for a house page. */
export function FollowButton({ locale, houseSlug, signedIn }: { locale: Locale; houseSlug: string; signedIn: boolean }) {
  const t = getDictionary(locale).me.following;
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!signedIn) return;
    api
      .get<{ following: boolean }>(`/api/v1/me/following/${houseSlug}`)
      .then((r) => setOn(r.following))
      .catch(() => setOn(false));
  }, [houseSlug, signedIn]);
  if (!signedIn) {
    return (
      <Link className={buttonClass({ variant: "outline", size: "sm" })} href={`/${locale}/login?next=${encodeURIComponent(`/${locale}/houses/${houseSlug}`)}`}>
        <Icon name="plus" size={16} />
        {t.follow}
      </Link>
    );
  }
  return (
    <button
      type="button"
      className={buttonClass({ variant: on ? "soft" : "outline", size: "sm" })}
      aria-pressed={!!on}
      disabled={on === null || busy}
      data-testid="follow-house"
      onClick={async () => {
        setBusy(true);
        try {
          if (on) await api.del(`/api/v1/me/following/${houseSlug}`);
          else await api.put(`/api/v1/me/following/${houseSlug}`, { notifyNewAuctions: true });
          setOn(!on);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Icon name={on ? "check" : "plus"} size={16} />
      {on ? t.following : t.follow}
    </button>
  );
}

/* ----------------------------- saved searches ----------------------------- */

export function criteriaHref(locale: Locale, c: SavedSearchCriteria): string {
  return routes.lots(locale, { q: c.q, category: c.category, house: c.house, when: c.when === "live" ? "upcoming" : c.when });
}

export function SavedSearchList({ locale, items }: { locale: Locale; items: SavedSearchDto[] }) {
  const t = getDictionary(locale).me.searches;
  const [rows, setRows] = useState(items);
  if (!rows.length) return <EmptyState title={t.empty} />;
  return (
    <ul className="f-rows" data-testid="saved-searches">
      {rows.map((s) => (
        <li key={s.id}>
          <span />
          <div>
            <strong>{s.name}</strong>
            <div className="f-meta">
              {Object.entries(s.criteria)
                .map(([k, v]) => `${t.criteria[k] ?? k}: ${String(v)}`)
                .join(" · ")}
            </div>
            <label className="f-checkbox">
              <input
                type="checkbox"
                checked={s.alertsEnabled}
                onChange={async (e) => {
                  const r = await api.patch<SavedSearchDto>(`/api/v1/me/saved-searches/${s.id}`, { alertsEnabled: e.target.checked });
                  setRows((cur) => cur.map((x) => (x.id === s.id ? r : x)));
                }}
              />
              <span>{t.alerts}</span>
            </label>
          </div>
          <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <Link className={buttonClass({ size: "sm" })} href={criteriaHref(locale, s.criteria)}>
              {t.run}
            </Link>
            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                if (!window.confirm(t.deleteConfirm)) return;
                await api.del(`/api/v1/me/saved-searches/${s.id}`);
                setRows((cur) => cur.filter((x) => x.id !== s.id));
              }}
            >
              {t.delete}
            </Button>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** "Save this search" on the lots page (signed-in users). Criteria come from the current URL. */
export function SaveSearchForm({ locale, criteria }: { locale: Locale; criteria: SavedSearchCriteria }) {
  const d = getDictionary(locale);
  const t = d.me.searches;
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const empty = !Object.values(criteria).some(Boolean);
  if (done) return <Notice tone="success">{t.saved}</Notice>;
  if (!open)
    return (
      <Button variant="outline" size="sm" onClick={() => setOpen(true)} disabled={empty} title={empty ? t.empty_criteria : undefined} data-testid="save-search">
        <Icon name="bell" size={16} />
        {t.save}
      </Button>
    );
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      await api.post("/api/v1/me/saved-searches", { name: String(f.get("name")), criteria, alertsEnabled: f.get("alerts") === "on" });
      setDone(true);
    } catch (err) {
      setError(err instanceof ClientApiError && err.code === "SAVED_SEARCH_LIMIT" ? t.limit : errorMessage(err, d.codes));
    }
  };
  return (
    <form className="f-form" onSubmit={submit} style={{ maxInlineSize: 420 }} data-testid="save-search-form">
      {error ? <Notice tone="error">{error}</Notice> : null}
      <Field id="search-name" label={t.name} required>
        <input id="search-name" name="name" className="f-input" required maxLength={120} defaultValue={criteria.q ?? ""} />
      </Field>
      <label className="f-checkbox">
        <input type="checkbox" name="alerts" defaultChecked />
        <span>{t.alerts}</span>
      </label>
      <Button type="submit">{t.save}</Button>
    </form>
  );
}

/* ------------------------- notification preferences ------------------------- */

export function NotificationPreferencesForm({ locale, initial }: { locale: Locale; initial: NotificationPreferencesDto }) {
  const t = getDictionary(locale).me.settings;
  const [prefs, setPrefs] = useState(initial);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const set = (type: NotificationType, ch: "inApp" | "email", v: boolean) => setPrefs((p) => ({ ...p, types: { ...p.types, [type]: { ...p.types[type], [ch]: v } } }));
  return (
    <form
      id="notifications"
      className="f-panel"
      data-testid="notification-prefs"
      onSubmit={async (e) => {
        e.preventDefault();
        setState("saving");
        try {
          setPrefs(await api.put<NotificationPreferencesDto>("/api/v1/me/notification-preferences", { types: prefs.types, liveSounds: prefs.liveSounds, marketing: prefs.marketing }));
          setState("saved");
        } catch {
          setState("error");
        }
      }}
    >
      <div className="f-panel__head">
        <h2>{t.notificationsTitle}</h2>
      </div>
      <p className="f-meta">{t.notificationsLead}</p>
      <div className="f-tablewrap">
        <table className="f-table">
          <thead>
            <tr>
              <th scope="col">{t.type}</th>
              <th scope="col">{t.inApp}</th>
              <th scope="col">{t.email}</th>
            </tr>
          </thead>
          <tbody>
            {NOTIFICATION_TYPES.map((type) => (
              <tr key={type}>
                <th scope="row" style={{ fontWeight: 500 }}>
                  {t.types[type]}
                </th>
                <td>
                  <input type="checkbox" aria-label={`${t.types[type]} — ${t.inApp}`} checked={prefs.types[type].inApp} onChange={(e) => set(type, "inApp", e.target.checked)} />
                </td>
                <td>
                  <input type="checkbox" aria-label={`${t.types[type]} — ${t.email}`} checked={prefs.types[type].email} onChange={(e) => set(type, "email", e.target.checked)} data-testid={`pref-email-${type}`} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <label className="f-checkbox">
        <input type="checkbox" checked={prefs.liveSounds} onChange={(e) => setPrefs((p) => ({ ...p, liveSounds: e.target.checked }))} />
        <span>{t.liveSounds}</span>
      </label>
      <label className="f-checkbox">
        <input type="checkbox" checked={prefs.marketing} onChange={(e) => setPrefs((p) => ({ ...p, marketing: e.target.checked }))} />
        <span>{t.marketing}</span>
      </label>
      {state === "saved" ? <Notice tone="success">{t.saved}</Notice> : null}
      {state === "error" ? <Notice tone="error">{getDictionary(locale).codes.generic}</Notice> : null}
      <Button type="submit" disabled={state === "saving"}>
        {t.save}
      </Button>
    </form>
  );
}
