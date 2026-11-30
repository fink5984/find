"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { bpsToPercent, parseDecimalToMinor, percentToBps, SUPPORTED_CURRENCIES, TAX_BASES, type ManageAuctionDto, type MediaAssetDto } from "@find/contracts";
import { Button, Field, Icon, Notice } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { api, errorMessage, minorToInput } from "@/lib/client-api";
import { apiPath, ws } from "@/lib/routes";
import { COMMON_TIMEZONES, isoToZonedInput, zonedInputToIso } from "@/lib/tz";

interface Band {
  from: string;
  step: string;
}

/**
 * Create / edit an auction. Times are entered in the AUCTION's timezone; money and rates are
 * converted to minor units / basis points with exact string arithmetic.
 */
export function AuctionForm({ locale, houseSlug, auction, defaultCurrency, defaultTimezone, canEdit }: { locale: Locale; houseSlug: string; auction?: ManageAuctionDto; defaultCurrency: string; defaultTimezone: string; canEdit: boolean }) {
  const t = getDictionary(locale);
  const f = t.auctionForm;
  const router = useRouter();
  const published = auction ? auction.publicationStatus === "PUBLISHED" || auction.publicationStatus === "SCHEDULED" : false;
  const locked = auction ? auction.publicationStatus === "CANCELLED" || auction.publicationStatus === "ARCHIVED" : false;
  const disabled = !canEdit || locked;

  const [timezone, setTimezone] = useState(auction?.timezone ?? defaultTimezone);
  const [format, setFormat] = useState(auction?.format ?? "LIVE");
  const [bands, setBands] = useState<Band[]>(auction?.biddingRules.map((r) => ({ from: minorToInput(r.fromMinor) || "0", step: minorToInput(r.incrementMinor) })) ?? [{ from: "0", step: "" }]);
  const [covers, setCovers] = useState<MediaAssetDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    api.get<{ items: MediaAssetDto[] }>(`${apiPath.house(houseSlug)}/media?status=READY&pageSize=60`).then((r) => setCovers(r.items)).catch(() => undefined);
  }, [houseSlug]);

  // Unsaved changes protection.
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  const timezones = useMemo(() => [...new Set([timezone, ...COMMON_TIMEZONES])], [timezone]);

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setSaved(false);
    const fd = new FormData(e.currentTarget);
    const text = (k: string) => String(fd.get(k) ?? "").trim();
    const nullable = (k: string) => text(k) || null;
    const when = (k: string) => (text(k) ? zonedInputToIso(text(k), timezone) : null);
    const premium = percentToBps(text("premium") || "0");
    const tax = percentToBps(text("tax") || "0");
    if (premium === null || tax === null) return setError(t.codes.generic);
    const rules = bands.filter((b) => b.step.trim());
    const biddingRules = rules.map((b) => ({ fromMinor: parseDecimalToMinor(b.from || "0", 2) ?? "", incrementMinor: parseDecimalToMinor(b.step, 2) ?? "" }));
    if (biddingRules.some((r) => !r.fromMinor || !r.incrementMinor)) return setError(t.codes.generic);

    const body = {
      auctionNumber: nullable("auctionNumber"),
      title: text("title"),
      subtitle: nullable("subtitle"),
      description: nullable("description"),
      coverAssetId: nullable("coverAssetId"),
      format,
      // Disabled selects are not submitted by the browser; fall back to the stored value.
      currency: text("currency") || auction?.currency || defaultCurrency,
      timezone,
      startsAt: when("startsAt"),
      endsAt: format === "TIMED" ? when("endsAt") : null,
      previewStartsAt: when("previewStartsAt"),
      previewEndsAt: when("previewEndsAt"),
      location: nullable("location"),
      buyerPremiumBps: premium,
      taxRateBps: tax,
      taxBase: text("taxBase"),
      terms: nullable("terms"),
      shippingInfo: nullable("shippingInfo"),
      collectionInfo: nullable("collectionInfo"),
      contactInfo: nullable("contactInfo"),
      registrationRequired: fd.get("registrationRequired") === "on",
      registrationNotes: nullable("registrationNotes"),
      registrationClosesAt: when("registrationClosesAt"),
      biddingRules,
    };
    setBusy(true);
    try {
      if (auction) {
        const patch: Record<string, unknown> = { ...body };
        if (published) {
          delete patch.format;
          delete patch.currency;
        }
        const res = await api.patch<ManageAuctionDto>(apiPath.auction(houseSlug, auction.slug), patch);
        setDirty(false);
        setSaved(true);
        if (res.slug !== auction.slug) router.replace(ws.auction(locale, houseSlug, res.slug));
        router.refresh();
      } else {
        const res = await api.post<ManageAuctionDto>(`${apiPath.house(houseSlug)}/auctions`, body);
        setDirty(false);
        router.push(ws.auction(locale, houseSlug, res.slug, "catalog"));
      }
    } catch (err) {
      setError(errorMessage(err, t.codes));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!auction || !window.confirm(f.deleteConfirm)) return;
    try {
      await api.del(apiPath.auction(houseSlug, auction.slug));
      router.push(ws.section(locale, houseSlug, "auctions"));
    } catch (err) {
      setError(errorMessage(err, t.codes));
    }
  };

  return (
    <form className="f-form" onSubmit={onSubmit} onChange={() => setDirty(true)} data-testid="auction-form">
      {error ? <Notice tone="error">{error}</Notice> : null}
      {saved ? <Notice tone="success">{t.account.saved}</Notice> : null}
      {dirty ? <Notice tone="warning">{t.ws.unsaved}</Notice> : null}
      <fieldset className="f-fieldset" disabled={disabled}>
        <legend>{f.basics}</legend>
        <div className="f-form-grid">
          <Field id="title" label={f.title} required className="f-span-all">
            <input id="title" name="title" className="f-input" required minLength={2} maxLength={200} defaultValue={auction?.title} />
          </Field>
          <Field id="subtitle" label={f.subtitle}>
            <input id="subtitle" name="subtitle" className="f-input" maxLength={250} defaultValue={auction?.subtitle ?? ""} />
          </Field>
          <Field id="auctionNumber" label={f.auctionNumber}>
            <input id="auctionNumber" name="auctionNumber" className="f-input f-input--ltr" maxLength={20} pattern="[A-Za-z0-9][A-Za-z0-9\-]{0,19}" defaultValue={auction?.auctionNumber ?? ""} />
          </Field>
          <Field id="description" label={f.description} className="f-span-all">
            <textarea id="description" name="description" className="f-textarea" maxLength={20000} defaultValue={auction?.description ?? ""} />
          </Field>
          <Field id="format" label={f.format} hint={published ? t.codes.FORMAT_LOCKED_AFTER_PUBLICATION : undefined}>
            <select id="format" className="f-select-input" value={format} onChange={(e) => setFormat(e.target.value as "LIVE" | "TIMED")} disabled={published}>
              <option value="LIVE">{t.status.format.LIVE}</option>
              <option value="TIMED">{t.status.format.TIMED}</option>
            </select>
          </Field>
          <Field id="coverAssetId" label={f.cover} hint={f.coverHint}>
            <select id="coverAssetId" name="coverAssetId" className="f-select-input" defaultValue={auction?.coverAssetId ?? ""}>
              <option value="">{f.noCover}</option>
              {covers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.originalFilename}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </fieldset>

      <fieldset className="f-fieldset" disabled={disabled}>
        <legend>{f.schedule}</legend>
        <div className="f-form-grid">
          <Field id="timezone" label={f.timezone} required>
            <select id="timezone" className="f-select-input" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
              {timezones.map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </select>
          </Field>
          <Field id="location" label={f.location}>
            <input id="location" name="location" className="f-input" maxLength={200} defaultValue={auction?.location ?? ""} />
          </Field>
          <Field id="startsAt" label={f.startsAt} required>
            <input id="startsAt" name="startsAt" type="datetime-local" className="f-input f-input--ltr" required defaultValue={isoToZonedInput(auction?.startsAt, timezone)} />
          </Field>
          {format === "TIMED" ? (
            <Field id="endsAt" label={f.endsAt} required>
              <input id="endsAt" name="endsAt" type="datetime-local" className="f-input f-input--ltr" required defaultValue={isoToZonedInput(auction?.endsAt, timezone)} />
            </Field>
          ) : (
            <span />
          )}
          <Field id="previewStartsAt" label={f.previewStartsAt}>
            <input id="previewStartsAt" name="previewStartsAt" type="datetime-local" className="f-input f-input--ltr" defaultValue={isoToZonedInput(auction?.previewStartsAt, timezone)} />
          </Field>
          <Field id="previewEndsAt" label={f.previewEndsAt}>
            <input id="previewEndsAt" name="previewEndsAt" type="datetime-local" className="f-input f-input--ltr" defaultValue={isoToZonedInput(auction?.previewEndsAt, timezone)} />
          </Field>
        </div>
      </fieldset>

      <fieldset className="f-fieldset" disabled={disabled}>
        <legend>{f.money}</legend>
        <div className="f-form-grid f-form-grid--3">
          <Field id="currency" label={f.currency} hint={auction && auction.lotCount > 0 ? f.currencyLocked : undefined}>
            <select id="currency" name="currency" className="f-select-input" defaultValue={auction?.currency ?? defaultCurrency} disabled={Boolean(auction && auction.lotCount > 0)}>
              {SUPPORTED_CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </Field>
          <Field id="premium" label={f.premium} hint={auction ? f.feeVersion(auction.feeVersion) : undefined}>
            <input id="premium" name="premium" inputMode="decimal" className="f-input f-input--ltr" defaultValue={auction ? bpsToPercent(auction.buyerPremiumBps) : "0"} />
          </Field>
          <Field id="tax" label={f.tax}>
            <input id="tax" name="tax" inputMode="decimal" className="f-input f-input--ltr" defaultValue={auction ? bpsToPercent(auction.taxRateBps) : "0"} />
          </Field>
          <Field id="taxBase" label={f.taxBase}>
            <select id="taxBase" name="taxBase" className="f-select-input" defaultValue={auction?.taxBase ?? "PREMIUM"}>
              {TAX_BASES.map((b) => (
                <option key={b} value={b}>
                  {f.taxBases[b]}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </fieldset>

      <fieldset className="f-fieldset" disabled={disabled}>
        <legend>{f.texts}</legend>
        <div className="f-form-grid">
          <Field id="terms" label={f.terms} className="f-span-all">
            <textarea id="terms" name="terms" className="f-textarea" maxLength={50000} defaultValue={auction?.terms ?? ""} />
          </Field>
          <Field id="shippingInfo" label={f.shipping}>
            <textarea id="shippingInfo" name="shippingInfo" className="f-textarea" maxLength={10000} defaultValue={auction?.shippingInfo ?? ""} />
          </Field>
          <Field id="collectionInfo" label={f.collection}>
            <textarea id="collectionInfo" name="collectionInfo" className="f-textarea" maxLength={10000} defaultValue={auction?.collectionInfo ?? ""} />
          </Field>
          <Field id="contactInfo" label={f.contact} className="f-span-all">
            <input id="contactInfo" name="contactInfo" className="f-input" maxLength={1000} defaultValue={auction?.contactInfo ?? ""} />
          </Field>
        </div>
      </fieldset>

      <fieldset className="f-fieldset" disabled={disabled}>
        <legend>{f.registration}</legend>
        <div className="f-form-grid">
          <label className="f-checkbox f-span-all">
            <input type="checkbox" name="registrationRequired" defaultChecked={auction?.registrationRequired ?? true} />
            <span>{f.registrationRequired}</span>
          </label>
          <Field id="registrationNotes" label={f.registrationNotes}>
            <textarea id="registrationNotes" name="registrationNotes" className="f-textarea" maxLength={5000} defaultValue={auction?.registrationNotes ?? ""} />
          </Field>
          <Field id="registrationClosesAt" label={f.registrationClosesAt}>
            <input id="registrationClosesAt" name="registrationClosesAt" type="datetime-local" className="f-input f-input--ltr" defaultValue={isoToZonedInput(auction?.registrationClosesAt, timezone)} />
          </Field>
        </div>
        <h3 style={{ fontSize: 15, margin: "18px 0 4px" }}>{f.increments}</h3>
        <p className="f-fieldset__hint">{f.incrementsHint}</p>
        <div className="f-stack" style={{ gap: 8 }}>
          {bands.map((b, i) => (
            <div key={i} className="f-inline">
              <label className="f-visually-hidden" htmlFor={`band-from-${i}`}>
                {f.from}
              </label>
              <span className="f-meta">{f.from}</span>
              <input id={`band-from-${i}`} className="f-input f-input--ltr" style={{ maxInlineSize: 140 }} inputMode="decimal" value={b.from} disabled={i === 0} onChange={(e) => setBands(bands.map((x, j) => (j === i ? { ...x, from: e.target.value } : x)))} />
              <span className="f-meta">{f.step}</span>
              <label className="f-visually-hidden" htmlFor={`band-step-${i}`}>
                {f.step}
              </label>
              <input id={`band-step-${i}`} className="f-input f-input--ltr" style={{ maxInlineSize: 140 }} inputMode="decimal" value={b.step} onChange={(e) => setBands(bands.map((x, j) => (j === i ? { ...x, step: e.target.value } : x)))} />
              {i > 0 ? (
                <button type="button" className="f-iconbtn" aria-label={t.ws.delete} onClick={() => setBands(bands.filter((_, j) => j !== i))}>
                  <Icon name="trash" size={17} />
                </button>
              ) : null}
            </div>
          ))}
          <div>
            <Button type="button" size="sm" variant="outline" onClick={() => setBands([...bands, { from: "", step: "" }])}>
              <Icon name="plus" size={16} /> {f.addBand}
            </Button>
          </div>
        </div>
      </fieldset>

      {disabled ? null : (
        <div className="f-form-actions">
          <Button type="submit" disabled={busy} data-testid="save-auction">
            {busy ? t.ws.saving : auction ? f.save : f.create}
          </Button>
          {auction && auction.publicationStatus === "DRAFT" && !auction.publishedAt ? (
            <Button type="button" variant="outline" onClick={() => void remove()}>
              {f.deleteDraft}
            </Button>
          ) : null}
        </div>
      )}
    </form>
  );
}
