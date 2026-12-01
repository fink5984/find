"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Button, describedBy, Field, Notice } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { api, errorMessage, hardNavigate } from "@/lib/client-api";

/**
 * Post-sign-in destination (Phase 04.6): the page the user started from. Only same-site relative
 * paths under a locale are honoured (no open redirects: no scheme, no host, no `//`, no `\`,
 * no `..` segments). Without a valid `next` the user lands on the public home page — never in
 * the management system unless sign-in started there.
 */
export function safeNext(next: string | undefined, locale: Locale): string {
  if (!next || next.length > 600) return `/${locale}`;
  if (next.startsWith("//") || next.includes("\\") || /(^|\/)\.\.(\/|$)/.test(next)) return `/${locale}`;
  return /^\/(he|en)(\/[\w\-./%?=&#+,~]*)?$/.test(next) ? next : `/${locale}`;
}

function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>, codes: Record<string, string>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e, codes));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, setError };
}

export function LoginForm({ locale, next, notice }: { locale: Locale; next?: string; notice?: string }) {
  const t = getDictionary(locale);
  const M = t.mfa;
  const { busy, error, run } = useSubmit();
  // Phase 04.7: an account with two-factor authentication completes sign-in with a code from its
  // authenticator app (or a single-use backup code). No session exists until the code is verified.
  const [step, setStep] = useState<"password" | "code">("password");
  const [useBackup, setUseBackup] = useState(false);
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    void run(async () => {
      const res = await api.post<{ twoFactorRedirect?: boolean }>("/api/auth/sign-in/email", { email: String(form.get("email")), password: String(form.get("password")), callbackURL: `/${locale}/account?verified=1` });
      if (res?.twoFactorRedirect) {
        setStep("code");
        return;
      }
      // Full navigation so the server-rendered header picks up the new session.
      hardNavigate(safeNext(next, locale));
    }, t.codes);
  };
  const onCode = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get("code") ?? "").replace(/\s+/g, "");
    void run(async () => {
      await api.post(useBackup ? "/api/auth/two-factor/verify-backup-code" : "/api/auth/two-factor/verify-totp", { code });
      hardNavigate(safeNext(next, locale));
    }, t.codes);
  };
  if (step === "code") {
    return (
      <form className="f-form" onSubmit={onCode} data-testid="mfa-form">
        <p className="f-meta">{useBackup ? M.backupLead : M.codeLead}</p>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <Field id="code" label={useBackup ? M.backupCode : M.code} required>
          <input id="code" name="code" className="f-input f-input--ltr" autoComplete="one-time-code" inputMode={useBackup ? "text" : "numeric"} required maxLength={useBackup ? 24 : 6} autoFocus />
        </Field>
        <Button type="submit" block disabled={busy}>
          {busy ? t.auth.working : M.verify}
        </Button>
        <p className="f-auth__alt">
          <button type="button" className="f-textbtn" onClick={() => setUseBackup((v) => !v)}>
            {useBackup ? M.useApp : M.useBackup}
          </button>
        </p>
      </form>
    );
  }
  return (
    <form className="f-form" onSubmit={onSubmit} noValidate={false} data-testid="login-form">
      {notice ? <Notice tone="success">{notice}</Notice> : null}
      {error ? <Notice tone="error">{error}</Notice> : null}
      <Field id="email" label={t.auth.email} required>
        <input id="email" name="email" type="email" className="f-input f-input--ltr" autoComplete="email" required maxLength={254} />
      </Field>
      <Field id="password" label={t.auth.password} required>
        <input id="password" name="password" type="password" className="f-input f-input--ltr" autoComplete="current-password" required maxLength={128} />
      </Field>
      <Button type="submit" block disabled={busy}>
        {busy ? t.auth.working : t.auth.signIn}
      </Button>
      <p className="f-auth__alt">
        <Link href={`/${locale}/forgot-password`}>{t.auth.forgot}</Link>
      </p>
    </form>
  );
}
export function RegisterForm({ locale, next, defaultEmail }: { locale: Locale; next?: string; defaultEmail?: string }) {
  const t = getDictionary(locale);
  const { busy, error, run } = useSubmit();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const email = String(form.get("email")).trim();
    // The verification link signs the user in and returns them here (e.g. to an invitation).
    const callbackURL = next ? safeNext(next, locale) : `/${locale}/account?verified=1`;
    void run(async () => {
      await api.post("/api/auth/sign-up/email", { name: String(form.get("name")).trim(), email, password: String(form.get("password")), callbackURL });
      setSentTo(email);
    }, t.codes);
  };
  if (sentTo) return <Notice tone="success">{t.auth.checkInbox(sentTo)}</Notice>;
  return (
    <form className="f-form" onSubmit={onSubmit} data-testid="register-form">
      {error ? <Notice tone="error">{error}</Notice> : null}
      <Field id="name" label={t.auth.name} required>
        <input id="name" name="name" className="f-input" autoComplete="name" required maxLength={120} />
      </Field>
      <Field id="email" label={t.auth.email} required>
        <input id="email" name="email" type="email" className="f-input f-input--ltr" autoComplete="email" required maxLength={254} defaultValue={defaultEmail} />
      </Field>
      <Field id="password" label={t.auth.password} hint={t.auth.passwordHint} required>
        <input id="password" name="password" type="password" className="f-input f-input--ltr" autoComplete="new-password" required minLength={10} maxLength={128} aria-describedby={describedBy("password", { hint: true })} />
      </Field>
      <label className="f-checkbox">
        <input type="checkbox" name="terms" required />
        <span>{t.auth.acceptTerms}</span>
      </label>
      <Button type="submit" block disabled={busy}>
        {busy ? t.auth.working : t.auth.register}
      </Button>
    </form>
  );
}

export function ForgotForm({ locale }: { locale: Locale }) {
  const t = getDictionary(locale);
  const { busy, error, run } = useSubmit();
  const [sent, setSent] = useState(false);
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    void run(async () => {
      await api.post("/api/auth/request-password-reset", { email: String(form.get("email")).trim(), redirectTo: `/${locale}/reset-password` });
      setSent(true);
    }, t.codes);
  };
  // Same response whether or not the account exists (no account enumeration).
  if (sent) return <Notice tone="success">{t.auth.resetSent}</Notice>;
  return (
    <form className="f-form" onSubmit={onSubmit}>
      {error ? <Notice tone="error">{error}</Notice> : null}
      <Field id="email" label={t.auth.email} required>
        <input id="email" name="email" type="email" className="f-input f-input--ltr" autoComplete="email" required maxLength={254} />
      </Field>
      <Button type="submit" block disabled={busy}>
        {busy ? t.auth.working : t.auth.sendReset}
      </Button>
    </form>
  );
}

export function ResetForm({ locale, token }: { locale: Locale; token: string | null }) {
  const t = getDictionary(locale);
  const { busy, error, run } = useSubmit();
  const [done, setDone] = useState(false);
  if (!token) return <Notice tone="error">{t.auth.invalidToken}</Notice>;
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    void run(async () => {
      await api.post("/api/auth/reset-password", { newPassword: String(form.get("password")), token });
      setDone(true);
    }, t.codes);
  };
  if (done)
    return (
      <div className="f-stack">
        <Notice tone="success">{t.auth.resetDone}</Notice>
        <Link href={`/${locale}/login`} className="f-btn f-btn--block">
          {t.auth.backToSignIn}
        </Link>
      </div>
    );
  return (
    <form className="f-form" onSubmit={onSubmit}>
      {error ? <Notice tone="error">{error}</Notice> : null}
      <Field id="password" label={t.auth.newPassword} hint={t.auth.passwordHint} required>
        <input id="password" name="password" type="password" className="f-input f-input--ltr" autoComplete="new-password" required minLength={10} maxLength={128} aria-describedby={describedBy("password", { hint: true })} />
      </Field>
      <Button type="submit" block disabled={busy}>
        {busy ? t.auth.working : t.auth.setPassword}
      </Button>
    </form>
  );
}
