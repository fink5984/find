"use client";

/**
 * Phase 04.7: two-factor authentication (TOTP) for the account. Enrolment needs the current
 * password, shows the key for an authenticator app (link or manual entry) and single-use backup
 * codes, and becomes active only after a first valid code. Disabling or regenerating codes needs
 * the password again. Everything goes through the authentication library's own endpoints.
 */
import { useState, type FormEvent } from "react";
import { Badge, Button, Field, Notice, Panel } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { api, errorMessage, hardNavigate } from "@/lib/client-api";

type Stage = { kind: "idle" } | { kind: "password"; action: "enable" | "disable" | "codes" } | { kind: "verify"; uri: string; secret: string; codes: string[] } | { kind: "codes"; codes: string[] };

export function TwoFactorPanel({ locale, enabled, required }: { locale: Locale; enabled: boolean; required: boolean }) {
  const t = getDictionary(locale);
  const M = t.mfa;
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const withPassword = async (e: FormEvent<HTMLFormElement>, action: "enable" | "disable" | "codes") => {
    e.preventDefault();
    const password = String(new FormData(e.currentTarget).get("password") ?? "");
    setBusy(true);
    setError(null);
    try {
      if (action === "enable") {
        const res = await api.post<{ totpURI: string; backupCodes: string[] }>("/api/auth/two-factor/enable", { password });
        const secret = new URL(res.totpURI).searchParams.get("secret") ?? "";
        setStage({ kind: "verify", uri: res.totpURI, secret, codes: res.backupCodes });
      } else if (action === "disable") {
        await api.post("/api/auth/two-factor/disable", { password });
        hardNavigate(window.location.pathname);
      } else {
        const res = await api.post<{ backupCodes: string[] }>("/api/auth/two-factor/generate-backup-codes", { password });
        setStage({ kind: "codes", codes: res.backupCodes });
      }
    } catch (err) {
      setError(errorMessage(err, t.codes));
    } finally {
      setBusy(false);
    }
  };

  const verify = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get("code") ?? "").replace(/\s+/g, "");
    setBusy(true);
    setError(null);
    try {
      await api.post("/api/auth/two-factor/verify-totp", { code });
      // The session is rotated on success; reload so every layout reads the new state.
      hardNavigate(window.location.pathname);
    } catch (err) {
      setError(errorMessage(err, t.codes));
    } finally {
      setBusy(false);
    }
  };

  const passwordForm = (action: "enable" | "disable" | "codes") => (
    <form className="f-form" onSubmit={(e) => void withPassword(e, action)}>
      <Field id={`mfa-password-${action}`} label={M.password} required>
        <input id={`mfa-password-${action}`} name="password" type="password" className="f-input f-input--ltr" autoComplete="current-password" required maxLength={128} autoFocus />
      </Field>
      <div className="f-form-actions">
        <Button type="submit" disabled={busy}>
          {action === "enable" ? M.continue : action === "disable" ? M.disable : M.newCodes}
        </Button>
        <Button type="button" variant="outline" onClick={() => setStage({ kind: "idle" })}>
          {M.cancel}
        </Button>
      </div>
    </form>
  );

  const codeList = (codes: string[]) => (
    <>
      <p className="f-meta">{M.codesLead}</p>
      <ul className="f-codes" data-testid="backup-codes">
        {codes.map((c) => (
          <li key={c}>
            <bdi>{c}</bdi>
          </li>
        ))}
      </ul>
    </>
  );

  return (
    <Panel title={M.title} id="mfa-title" action={enabled ? <Badge tone="positive">{M.on}</Badge> : <Badge tone="neutral">{M.off}</Badge>}>
      <div className="f-stack" data-testid="mfa-panel">
        {required && !enabled ? <Notice tone="warning">{M.requiredNotice}</Notice> : null}
        {error ? <Notice tone="error">{error}</Notice> : null}
        {stage.kind === "idle" ? (
          <>
            <p className="f-meta">{enabled ? M.enabledLead : M.lead}</p>
            <div className="f-form-actions">
              {enabled ? (
                <>
                  <Button variant="outline" onClick={() => setStage({ kind: "password", action: "codes" })}>
                    {M.newCodes}
                  </Button>
                  <Button variant="outline" onClick={() => setStage({ kind: "password", action: "disable" })}>
                    {M.disable}
                  </Button>
                </>
              ) : (
                <Button onClick={() => setStage({ kind: "password", action: "enable" })} data-testid="mfa-enable">
                  {M.enable}
                </Button>
              )}
            </div>
            {enabled && required ? <p className="f-meta">{M.disableWarning}</p> : null}
          </>
        ) : null}
        {stage.kind === "password" ? passwordForm(stage.action) : null}
        {stage.kind === "verify" ? (
          <>
            <ol className="f-steps">
              <li>
                {M.step1}{" "}
                <a href={stage.uri} className="f-textbtn">
                  {M.openApp}
                </a>
              </li>
              <li>
                {M.step2}
                <code className="f-secret" data-testid="mfa-secret">
                  <bdi>{stage.secret.replace(/(.{4})/g, "$1 ").trim()}</bdi>
                </code>
              </li>
              <li>{M.step3}</li>
            </ol>
            {codeList(stage.codes)}
            <form className="f-form" onSubmit={(e) => void verify(e)}>
              <Field id="mfa-code" label={M.code} required>
                <input id="mfa-code" name="code" className="f-input f-input--ltr" autoComplete="one-time-code" inputMode="numeric" required maxLength={6} />
              </Field>
              <div className="f-form-actions">
                <Button type="submit" disabled={busy} data-testid="mfa-verify">
                  {M.verify}
                </Button>
              </div>
            </form>
          </>
        ) : null}
        {stage.kind === "codes" ? (
          <>
            {codeList(stage.codes)}
            <Button variant="outline" onClick={() => setStage({ kind: "idle" })}>
              {M.done}
            </Button>
          </>
        ) : null}
      </div>
    </Panel>
  );
}
