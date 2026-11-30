"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import type { MeDto, MyRegistrationDto } from "@find/contracts";
import { Badge, Button, Field, Icon, Notice, Panel, type BadgeTone } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { formatDateTime, formatMoney } from "@/i18n/format";
import { api, errorMessage, hardNavigate } from "@/lib/client-api";

const REG_TONE: Record<string, BadgeTone> = { PENDING: "brand", INFO_REQUESTED: "live", APPROVED: "positive", DECLINED: "negative", SUSPENDED: "negative", REVOKED: "negative", WITHDRAWN: "neutral" };

export function RegistrationBadge({ status, locale }: { status: MyRegistrationDto["status"]; locale: Locale }) {
  return <Badge tone={REG_TONE[status] ?? "neutral"}>{getDictionary(locale).regStatus[status]}</Badge>;
}

export function ProfilePanel({ me, locale }: { me: MeDto; locale: Locale }) {
  const t = getDictionary(locale);
  const router = useRouter();
  const [state, setState] = useState<{ ok?: boolean; error?: string }>({});
  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    try {
      await api.patch("/api/v1/me", { name: String(form.get("name")), preferredLocale: String(form.get("locale")) });
      setState({ ok: true });
      router.refresh();
    } catch (err) {
      setState({ error: errorMessage(err, t.codes) });
    }
  };
  return (
    <Panel title={t.account.profile} id="profile-title">
      <form className="f-form" onSubmit={onSubmit}>
        {state.ok ? <Notice tone="success">{t.account.saved}</Notice> : null}
        {state.error ? <Notice tone="error">{state.error}</Notice> : null}
        <div className="f-form-grid">
          <Field id="name" label={t.auth.name} required>
            <input id="name" name="name" className="f-input" defaultValue={me.name} required maxLength={120} />
          </Field>
          <Field id="email-ro" label={t.auth.email} hint={me.emailVerified ? t.account.verified : t.account.unverified}>
            <input id="email-ro" className="f-input f-input--ltr" value={me.email} readOnly disabled />
          </Field>
          <Field id="locale" label={t.account.language}>
            <select id="locale" name="locale" className="f-select-input" defaultValue={me.preferredLocale ?? locale}>
              <option value="he">עברית</option>
              <option value="en">English</option>
            </select>
          </Field>
        </div>
        <div className="f-form-actions">
          <Button type="submit">{t.account.save}</Button>
        </div>
      </form>
    </Panel>
  );
}

interface SessionRow {
  id: string;
  token: string;
  createdAt: string;
  updatedAt: string;
  userAgent?: string | null;
  ipAddress?: string | null;
}

export function SecurityPanel({ locale, currentSessionHint }: { locale: Locale; currentSessionHint?: string }) {
  const t = getDictionary(locale);
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [sessions, setSessions] = useState<SessionRow[] | null>(null);
  const [current, setCurrent] = useState<string | null>(currentSessionHint ?? null);

  type SessionsResult = { list: SessionRow[]; token: string | null };
  const fetchSessions = async (): Promise<SessionsResult> => {
    try {
      const [list, session] = await Promise.all([api.get<SessionRow[]>("/api/auth/list-sessions"), api.get<{ session?: { token: string } } | null>("/api/auth/get-session")]);
      return { list, token: session?.session?.token ?? null };
    } catch {
      return { list: [], token: null };
    }
  };
  const apply = (r: SessionsResult) => {
    setSessions(r.list);
    setCurrent(r.token);
  };
  const load = () => fetchSessions().then(apply);
  useEffect(() => {
    let active = true;
    void fetchSessions().then((r) => active && apply(r));
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once on mount; helpers only call stable setters
  }, []);

  const changePassword = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formEl = e.currentTarget;
    const form = new FormData(formEl);
    try {
      await api.post("/api/auth/change-password", { currentPassword: String(form.get("current")), newPassword: String(form.get("next")), revokeOtherSessions: true });
      formEl.reset();
      setMsg({ tone: "success", text: t.account.passwordChanged });
      void load();
    } catch (err) {
      setMsg({ tone: "error", text: errorMessage(err, t.codes) });
    }
  };

  const revoke = async (token: string) => {
    await api.post("/api/auth/revoke-session", { token }).catch(() => undefined);
    void load();
  };

  return (
    <Panel title={t.account.security} id="security-title">
      <div className="f-stack">
        {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}
        <form className="f-form" onSubmit={changePassword}>
          <h3 style={{ fontSize: 16 }}>{t.account.changePassword}</h3>
          <div className="f-form-grid">
            <Field id="current" label={t.account.currentPassword} required>
              <input id="current" name="current" type="password" className="f-input f-input--ltr" autoComplete="current-password" required />
            </Field>
            <Field id="next" label={t.auth.newPassword} hint={t.auth.passwordHint} required>
              <input id="next" name="next" type="password" className="f-input f-input--ltr" autoComplete="new-password" minLength={10} required />
            </Field>
          </div>
          <div className="f-form-actions">
            <Button type="submit" variant="outline">
              {t.account.changePassword}
            </Button>
          </div>
        </form>

        <div>
          <h3 style={{ fontSize: 16, marginBlockEnd: 8 }}>{t.account.sessions}</h3>
          <ul className="f-list" data-testid="sessions">
            {(sessions ?? []).map((s) => (
              <li key={s.id}>
                <div>
                  <div>{describeAgent(s.userAgent)}</div>
                  <div className="f-meta">
                    {t.account.lastActive}: <bdi>{formatDateTime(s.updatedAt, Intl.DateTimeFormat().resolvedOptions().timeZone, locale)}</bdi>
                  </div>
                </div>
                {s.token === current ? (
                  <Badge tone="positive">{t.account.thisDevice}</Badge>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => void revoke(s.token)}>
                    {t.account.revoke}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
        <div className="f-form-actions">
          <Button
            variant="outline"
            onClick={async () => {
              await api.post("/api/auth/sign-out", {}).catch(() => undefined);
              hardNavigate(`/${locale}`);
            }}
          >
            <Icon name="logout" size={17} />
            {t.auth.signOut}
          </Button>
        </div>
      </div>
    </Panel>
  );
}

function describeAgent(ua: string | null | undefined): string {
  if (!ua) return "—";
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
  return [browser, os].filter(Boolean).join(" · ");
}

export function DeactivatePanel({ locale }: { locale: Locale }) {
  const t = getDictionary(locale);
  const [error, setError] = useState<string | null>(null);
  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    try {
      await api.post("/api/v1/me/deactivate", { password: String(form.get("password")) });
      hardNavigate(`/${locale}`);
    } catch (err) {
      setError(errorMessage(err, t.codes));
    }
  };
  return (
    <Panel title={t.account.deactivate} id="deactivate-title">
      <form className="f-form" onSubmit={onSubmit}>
        <p className="f-muted">{t.account.deactivateBody}</p>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <Field id="deactivate-password" label={t.account.currentPassword} required>
          <input id="deactivate-password" name="password" type="password" className="f-input f-input--ltr" autoComplete="current-password" required />
        </Field>
        <div className="f-form-actions">
          <Button type="submit" variant="outline">
            {t.account.deactivateConfirm}
          </Button>
        </div>
      </form>
    </Panel>
  );
}

export function MyRegistrations({ items, locale }: { items: MyRegistrationDto[]; locale: Locale }) {
  const t = getDictionary(locale);
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  if (!items.length) return <Notice>{t.account.noRegistrations}</Notice>;

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      router.refresh();
    } catch (err) {
      setError(errorMessage(err, t.codes));
    }
  };

  return (
    <div className="f-stack" data-testid="my-registrations">
      {error ? <Notice tone="error">{error}</Notice> : null}
      {items.map((r) => (
        <Panel key={r.id} title={r.auction.title} headingLevel="h3" action={<RegistrationBadge status={r.status} locale={locale} />}>
          <dl className="f-kv">
            <dt>{t.lot.house}</dt>
            <dd>{r.house.name}</dd>
            <dt>{t.auction.startsAt}</dt>
            <dd>{formatDateTime(r.auction.startsAt, r.auction.timezone, locale)}</dd>
            {r.biddingLimit ? (
              <>
                <dt>{t.account.biddingLimit}</dt>
                <dd>
                  <bdi>{formatMoney(r.biddingLimit, locale)}</bdi>
                </dd>
              </>
            ) : null}
            {r.staffMessage ? (
              <>
                <dt>{t.account.houseMessage}</dt>
                <dd>{r.staffMessage}</dd>
              </>
            ) : null}
          </dl>
          {r.status === "INFO_REQUESTED" ? (
            <form
              className="f-form"
              style={{ marginBlockStart: 14 }}
              onSubmit={(e) => {
                e.preventDefault();
                const message = String(new FormData(e.currentTarget).get("message"));
                void act(() => api.post(`/api/v1/me/registrations/${r.id}/respond`, { message }));
              }}
            >
              <Field id={`respond-${r.id}`} label={t.account.respond} required>
                <textarea id={`respond-${r.id}`} name="message" className="f-textarea" required maxLength={2000} />
              </Field>
              <div className="f-form-actions">
                <Button type="submit">{t.account.send}</Button>
              </div>
            </form>
          ) : null}
          {["PENDING", "INFO_REQUESTED", "APPROVED"].includes(r.status) ? (
            <div className="f-form-actions" style={{ marginBlockStart: 12 }}>
              <Button size="sm" variant="outline" onClick={() => void act(() => api.post(`/api/v1/me/registrations/${r.id}/withdraw`, {}))}>
                {t.account.withdraw}
              </Button>
            </div>
          ) : null}
        </Panel>
      ))}
    </div>
  );
}
