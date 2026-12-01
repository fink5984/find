"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useMemo, useState, type FormEvent } from "react";
import { bpsToPercent, parseDecimalToMinor } from "@find/contracts";
import { Amount, Button, buttonClass, Dialog, Field, Icon, Notice } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { currencyExponent, formatMoney } from "@/i18n/format";
import { api, ClientApiError } from "@/lib/client-api";

/**
 * "Back to catalogue" that keeps the visitor's filters and scroll position: when the previous page
 * was this auction's catalogue, go back in history; otherwise open the catalogue.
 */
export function BackToCatalog({ href, label }: { href: string; label: string }) {
  const router = useRouter();
  // Decided at click time (no effect): the referrer is only read in the browser.
  const cameFromCatalog = () => {
    try {
      const ref = document.referrer ? new URL(document.referrer) : null;
      return !!ref && ref.origin === window.location.origin && ref.pathname === href.split("?")[0];
    } catch {
      return false;
    }
  };
  return (
    <Link
      className="f-textbtn"
      href={href}
      data-testid="back-to-catalog"
      onClick={(e) => {
        if (cameFromCatalog()) {
          e.preventDefault();
          router.back();
        }
      }}
    >
      <Icon name="arrow" back size={16} /> {label}
    </Link>
  );
}

/** Share: native share sheet where available, else copy the canonical link. */
export function ShareButton({ locale, title }: { locale: Locale; title: string }) {
  const t = getDictionary(locale).cat.lot;
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={buttonClass({ variant: "outline", size: "sm" })}
      data-testid="share-lot"
      onClick={async () => {
        const url = window.location.origin + window.location.pathname;
        try {
          if (navigator.share) {
            await navigator.share({ title, url });
            return;
          }
          await navigator.clipboard.writeText(url);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 2500);
        } catch {
          /* share cancelled */
        }
      }}
    >
      <Icon name="share" size={16} />
      {copied ? t.copied : t.share}
      <span className="f-visually-hidden" role="status">
        {copied ? t.copied : ""}
      </span>
    </button>
  );
}

/** Question to the auction house (stored, rate-limited server-side; the house answers by notification). */
export function InquiryButton({ locale, houseSlug, auctionSlug, lotNumber, signedIn }: { locale: Locale; houseSlug: string; auctionSlug: string; lotNumber: string; signedIn: boolean }) {
  const t = getDictionary(locale).me.inquiry;
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<"idle" | "sent" | "error" | "limited" | "duplicate">("idle");
  if (!signedIn) {
    return (
      <Link className={buttonClass({ variant: "outline", size: "sm" })} href={`/${locale}/login?next=${encodeURIComponent(pathname ?? `/${locale}`)}`}>
        <Icon name="mail" size={16} />
        {t.signIn}
      </Link>
    );
  }
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const message = String(new FormData(e.currentTarget).get("message") ?? "");
    setBusy(true);
    try {
      await api.post(`/api/v1/houses/${encodeURIComponent(houseSlug)}/auctions/${encodeURIComponent(auctionSlug)}/lots/${encodeURIComponent(lotNumber)}/inquiries`, { message });
      setState("sent");
    } catch (err) {
      setState(err instanceof ClientApiError && err.status === 429 ? "limited" : err instanceof ClientApiError && err.code === "DUPLICATE_INQUIRY" ? "duplicate" : "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" className={buttonClass({ variant: "outline", size: "sm" })} onClick={() => setOpen(true)} data-testid="ask-house">
        <Icon name="mail" size={16} />
        {t.ask}
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title={t.title} closeLabel={getDictionary(locale).lot.close}>
        {state === "sent" ? (
          <Notice tone="success">{t.sent}</Notice>
        ) : (
          <form className="f-form" onSubmit={submit} data-testid="inquiry-form">
            <p className="f-meta">{t.lead}</p>
            {state === "limited" ? <Notice tone="error">{t.rateLimited}</Notice> : null}
            {state === "duplicate" ? <Notice tone="warning">{t.duplicate}</Notice> : null}
            {state === "error" ? <Notice tone="error">{getDictionary(locale).codes.generic}</Notice> : null}
            <Field id="inquiry-message" label={t.label} required>
              <textarea id="inquiry-message" name="message" className="f-input" rows={5} minLength={5} maxLength={2000} required />
            </Field>
            <Button type="submit" disabled={busy}>
              {t.send}
            </Button>
          </form>
        )}
      </Dialog>
    </>
  );
}

/**
 * Estimated cost before bidding: hammer + buyer's premium (+ tax only when the auction defines it).
 * Exact integer arithmetic in minor units; shipping and undefined costs are explicitly excluded.
 */
export function CostEstimator({ locale, currency, premiumBps, taxRateBps, taxBase, initialMinor }: { locale: Locale; currency: string; premiumBps: number; taxRateBps: number | null; taxBase: "NONE" | "PREMIUM" | "HAMMER_AND_PREMIUM" | null; initialMinor: string }) {
  const t = getDictionary(locale).cat.lot;
  const exp = currencyExponent(currency);
  const [text, setText] = useState(() => {
    const m = BigInt(initialMinor);
    const unit = 10n ** BigInt(exp);
    return m % unit === 0n ? (m / unit).toString() : (Number(m) / Number(unit)).toFixed(exp);
  });
  const calc = useMemo(() => {
    const minor = parseDecimalToMinor(text, exp);
    if (minor === null) return null;
    const hammer = BigInt(minor);
    const premium = (hammer * BigInt(premiumBps) + 5000n) / 10000n;
    const taxable = taxBase === "HAMMER_AND_PREMIUM" ? hammer + premium : taxBase === "PREMIUM" ? premium : 0n;
    const tax = taxRateBps && taxBase && taxBase !== "NONE" ? (taxable * BigInt(taxRateBps) + 5000n) / 10000n : 0n;
    const money = (v: bigint) => formatMoney({ amountMinor: v.toString(), currency }, locale);
    return { hammer: money(hammer), premium: money(premium), tax: tax ? money(tax) : null, total: money(hammer + premium + tax) };
  }, [text, exp, premiumBps, taxRateBps, taxBase, currency, locale]);
  const taxKnown = !!taxRateBps && taxBase !== null && taxBase !== "NONE";
  return (
    <section className="f-panel f-costcalc" aria-labelledby="cost-title" data-testid="cost-estimator">
      <div className="f-panel__head">
        <h2 id="cost-title">{t.costTitle}</h2>
      </div>
      <p className="f-meta">{t.costLead}</p>
      <Field id="cost-hammer" label={`${t.costHammer} (${currency})`}>
        <input id="cost-hammer" className="f-input f-input--ltr" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      {calc ? (
        <dl>
          <dt>{t.costHammer}</dt>
          <dd>
            <Amount>{calc.hammer}</Amount>
          </dd>
          <dt>{t.costPremium(bpsToPercent(premiumBps))}</dt>
          <dd>
            <Amount>{calc.premium}</Amount>
          </dd>
          {calc.tax ? (
            <>
              <dt>{t.costTax(bpsToPercent(taxRateBps ?? 0))}</dt>
              <dd>
                <Amount>{calc.tax}</Amount>
              </dd>
            </>
          ) : null}
          <dt className="f-costcalc__total">{t.costTotal}</dt>
          <dd className="f-costcalc__total" data-testid="cost-total">
            <Amount>{calc.total}</Amount>
          </dd>
        </dl>
      ) : null}
      <p className="f-meta">
        {t.costExcludes} {taxKnown ? null : t.costUnknownTax}
      </p>
    </section>
  );
}
