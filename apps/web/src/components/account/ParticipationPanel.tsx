"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import type { MyRegistrationDto } from "@find/contracts";
import { Button, buttonClass, Field, Notice } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { api, ClientApiError, errorMessage } from "@/lib/client-api";
import { RegistrationBadge } from "./AccountPanels";

interface Lookup {
  registrationRequired: boolean;
  registration: MyRegistrationDto | null;
}

/**
 * "Take part in this auction": request participation (bidding itself arrives in package 03).
 * Rendered on the public auction page; state is loaded client-side so the page stays cacheable.
 */
export function ParticipationPanel({ locale, houseSlug, auctionSlug, signedIn, emailVerified, registrationRequired, closed }: { locale: Locale; houseSlug: string; auctionSlug: string; signedIn: boolean; emailVerified: boolean; registrationRequired: boolean; closed: boolean }) {
  const t = getDictionary(locale);
  const [state, setState] = useState<Lookup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const here = `/${locale}/houses/${houseSlug}/auctions/${auctionSlug}`;

  useEffect(() => {
    if (!signedIn) return;
    api
      .get<Lookup>(`/api/v1/me/registrations/lookup?house=${encodeURIComponent(houseSlug)}&auction=${encodeURIComponent(auctionSlug)}`)
      .then(setState)
      .catch((e: unknown) => setError(e instanceof ClientApiError && e.status === 401 ? null : errorMessage(e, t.codes)));
  }, [signedIn, houseSlug, auctionSlug, t.codes]);

  const request = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const message = String(new FormData(e.currentTarget).get("message") ?? "").trim();
      const registration = await api.post<MyRegistrationDto>("/api/v1/me/registrations", { houseSlug, auctionSlug, message: message || null });
      setState({ registrationRequired: true, registration });
    } catch (err) {
      setError(errorMessage(err, t.codes));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="f-panel f-panel--warm" aria-labelledby="participation-title" data-testid="participation">
      <div className="f-panel__head">
        <h2 id="participation-title">{t.participation.title}</h2>
        {state?.registration ? <RegistrationBadge status={state.registration.status} locale={locale} /> : null}
      </div>
      <p className="f-muted" style={{ marginBlockEnd: 12 }}>
        {registrationRequired ? t.participation.required : t.participation.notRequired}
      </p>
      {error ? <Notice tone="error">{error}</Notice> : null}
      {!registrationRequired || closed ? null : !signedIn ? (
        <Link className={buttonClass()} href={`/${locale}/login?next=${encodeURIComponent(here)}`}>
          {t.participation.signIn}
        </Link>
      ) : !emailVerified ? (
        <Notice tone="warning">{t.participation.verifyFirst}</Notice>
      ) : state?.registration && state.registration.status !== "WITHDRAWN" ? (
        <div className="f-stack">
          {state.registration.status === "PENDING" ? <Notice tone="success">{t.participation.sent}</Notice> : null}
          <Link className={buttonClass({ variant: "outline", size: "sm" })} href={`/${locale}/account`}>
            {t.participation.manage}
          </Link>
        </div>
      ) : state ? (
        <form className="f-form" onSubmit={request}>
          <Field id="participation-message" label={t.participation.message}>
            <textarea id="participation-message" name="message" className="f-textarea" maxLength={2000} />
          </Field>
          <div className="f-form-actions">
            <Button type="submit" disabled={busy} data-testid="request-participation">
              {busy ? t.auth.working : t.participation.request}
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
