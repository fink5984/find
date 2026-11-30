"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import type { AdminHouseDto } from "@find/contracts";
import { Button, Field, Notice, Panel } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { api, errorMessage } from "@/lib/client-api";

function useAction(locale: Locale) {
  const t = getDictionary(locale);
  const router = useRouter();
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const run = async (fn: () => Promise<unknown>, success: string, after?: (r: unknown) => void) => {
    setMessage(null);
    try {
      const r = await fn();
      setMessage({ tone: "success", text: success });
      after?.(r);
      router.refresh();
    } catch (e) {
      setMessage({ tone: "error", text: errorMessage(e, t.codes) });
    }
  };
  return { t, message, run, router };
}

export function CreateHouseForm({ locale }: { locale: Locale }) {
  const { t, message, run, router } = useAction(locale);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const text = (k: string) => String(fd.get(k) ?? "").trim();
    void run(
      () => api.post<AdminHouseDto>("/api/v1/admin/houses", { slug: text("slug"), name: text("name"), timezone: text("timezone"), countryCode: text("countryCode").toUpperCase() || null, city: text("city") || null, defaultCurrency: text("defaultCurrency") }),
      t.account.saved,
      (r) => router.push(`/${locale}/management/platform/houses/${(r as AdminHouseDto).slug}`),
    );
  };
  return (
    <Panel title={t.admin.newHouse} id="new-house" tone="warm">
      <form className="f-form" onSubmit={submit} data-testid="create-house">
        {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
        <div className="f-form-grid f-form-grid--3">
          <Field id="house-name" label={t.settings.name} required>
            <input id="house-name" name="name" className="f-input" required minLength={2} maxLength={160} />
          </Field>
          <Field id="house-slug" label={t.admin.slug} required hint="a-z, 0-9, -">
            <input id="house-slug" name="slug" className="f-input f-input--ltr" required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={80} />
          </Field>
          <Field id="house-tz" label={t.settings.timezone} required>
            <input id="house-tz" name="timezone" className="f-input f-input--ltr" defaultValue="Asia/Jerusalem" required />
          </Field>
          <Field id="house-city" label={t.settings.city}>
            <input id="house-city" name="city" className="f-input" maxLength={120} />
          </Field>
          <Field id="house-country" label={t.settings.country}>
            <input id="house-country" name="countryCode" className="f-input f-input--ltr" defaultValue="IL" maxLength={2} />
          </Field>
          <Field id="house-currency" label={t.settings.currency}>
            <select id="house-currency" name="defaultCurrency" className="f-select-input" defaultValue="ILS">
              {["ILS", "USD", "EUR", "GBP"].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </Field>
        </div>
        <div className="f-form-actions">
          <Button type="submit">{t.admin.create}</Button>
        </div>
      </form>
    </Panel>
  );
}

export function AdminHouseActions({ locale, house }: { locale: Locale; house: AdminHouseDto }) {
  const { t, message, run } = useAction(locale);
  const base = `/api/v1/admin/houses/${house.slug}`;
  const [reason, setReason] = useState("");

  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const text = (k: string) => String(fd.get(k) ?? "").trim();
    void run(() => api.patch(base, { name: text("name"), description: text("description") || null, city: text("city") || null, timezone: text("timezone"), publicationStatus: text("publicationStatus") }), t.account.saved);
  };

  const invite = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formEl = e.currentTarget;
    const email = String(new FormData(formEl).get("email") ?? "").trim();
    void run(() => api.post(`${base}/owner-invitations`, { email }), t.admin.ownerInvited, () => formEl.reset());
  };

  return (
    <div className="f-stack">
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      <Panel title={t.admin.inviteOwner} id="invite-owner" tone="warm">
        <form className="f-inline" onSubmit={invite} data-testid="invite-owner">
          <label className="f-visually-hidden" htmlFor="owner-email">
            {t.auth.email}
          </label>
          <input id="owner-email" name="email" type="email" required className="f-input f-input--ltr" style={{ maxInlineSize: 320 }} placeholder={t.auth.email} />
          <Button type="submit">{t.admin.inviteOwner}</Button>
        </form>
      </Panel>
      <Panel title={t.admin.details} id="house-details">
        <form className="f-form" onSubmit={save}>
          <div className="f-form-grid">
            <Field id="a-name" label={t.settings.name} required>
              <input id="a-name" name="name" className="f-input" defaultValue={house.name} required />
            </Field>
            <Field id="a-visibility" label={t.settings.visibility}>
              <select id="a-visibility" name="publicationStatus" className="f-select-input" defaultValue={house.publicationStatus}>
                <option value="PUBLISHED">{t.settings.visible}</option>
                <option value="DRAFT">{t.settings.hidden}</option>
              </select>
            </Field>
            <Field id="a-city" label={t.settings.city}>
              <input id="a-city" name="city" className="f-input" defaultValue={house.city ?? ""} />
            </Field>
            <Field id="a-tz" label={t.settings.timezone}>
              <input id="a-tz" name="timezone" className="f-input f-input--ltr" defaultValue={house.timezone} />
            </Field>
            <Field id="a-desc" label={t.settings.description} className="f-span-all">
              <textarea id="a-desc" name="description" className="f-textarea" defaultValue={house.description ?? ""} />
            </Field>
          </div>
          <div className="f-form-actions">
            <Button type="submit">{t.admin.save}</Button>
          </div>
        </form>
      </Panel>
      <Panel title={house.status === "ACTIVE" ? t.admin.suspend : t.admin.activate} id="house-status">
        {house.status === "ACTIVE" ? (
          <div className="f-stack">
            <Field id="suspend-reason" label={t.admin.suspendReason} required>
              <textarea id="suspend-reason" className="f-textarea" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
            </Field>
            <div>
              <Button variant="outline" disabled={reason.trim().length < 3} onClick={() => void run(() => api.post(`${base}/suspend`, { reason: reason.trim() }), t.account.saved)}>
                {t.admin.suspend}
              </Button>
            </div>
          </div>
        ) : (
          <div className="f-stack">
            {house.suspendedReason ? <Notice tone="warning">{house.suspendedReason}</Notice> : null}
            <div>
              <Button onClick={() => void run(() => api.post(`${base}/activate`, {}), t.account.saved)}>{t.admin.activate}</Button>
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}
