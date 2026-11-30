"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { parseDecimalToMinor, type RegistrationDto, type RegistrationStatus } from "@find/contracts";
import { Badge, Button, Dialog, Field, Notice, type BadgeTone } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { formatMoney, formatShortDateTime } from "@/i18n/format";
import { api, errorMessage, minorToInput } from "@/lib/client-api";
import { apiPath } from "@/lib/routes";

const TONE: Record<RegistrationStatus, BadgeTone> = { PENDING: "brand", INFO_REQUESTED: "live", APPROVED: "positive", DECLINED: "negative", SUSPENDED: "negative", REVOKED: "negative", WITHDRAWN: "neutral" };

/** Which decisions are offered for each status (the API enforces the same state machine). */
const ACTIONS: Record<RegistrationStatus, string[]> = {
  PENDING: ["approve", "request_info", "decline"],
  INFO_REQUESTED: ["approve", "decline"],
  APPROVED: ["set_limit", "suspend", "revoke"],
  SUSPENDED: ["reinstate", "revoke"],
  DECLINED: ["approve"],
  REVOKED: [],
  WITHDRAWN: [],
};

const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function BiddersManager({ locale, houseSlug, items, canReview }: { locale: Locale; houseSlug: string; items: RegistrationDto[]; canReview: boolean }) {
  const t = getDictionary(locale);
  const b = t.bidders;
  const router = useRouter();
  const [open, setOpen] = useState<RegistrationDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const decide = async (action: string, form: HTMLFormElement) => {
    if (!open) return;
    const fd = new FormData(form);
    const limitText = String(fd.get("limit") ?? "").trim();
    const limit = limitText ? parseDecimalToMinor(limitText, 2) : null;
    if (limitText && !limit) return setError(t.codes.generic);
    setBusy(true);
    setError(null);
    try {
      const updated = await api.post<RegistrationDto>(`${apiPath.house(houseSlug)}/registrations/${open.id}/decision`, {
        action,
        ...(action === "approve" || action === "set_limit" ? { biddingLimitMinor: limit } : {}),
        ...(action !== "set_limit" && action !== "reinstate" ? { staffMessage: String(fd.get("staffMessage") ?? "").trim() || null, internalNote: String(fd.get("internalNote") ?? "").trim() || null } : {}),
      });
      setOpen(updated);
      router.refresh();
    } catch (e) {
      setError(errorMessage(e, t.codes));
    } finally {
      setBusy(false);
    }
  };

  if (!items.length) return <Notice>{b.empty}</Notice>;

  return (
    <>
      <div className="f-tablewrap">
        <table className="f-table" data-testid="registrations-table">
          <thead>
            <tr>
              <th scope="col">{b.cols.bidder}</th>
              <th scope="col">{b.cols.auction}</th>
              <th scope="col">{b.cols.status}</th>
              <th scope="col">{b.cols.limit}</th>
              <th scope="col">{b.cols.updated}</th>
              <th scope="col">
                <span className="f-visually-hidden">{b.review}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((r) => (
              <tr key={r.id}>
                <td>
                  <strong>{r.bidder.name}</strong>
                  <div className="f-meta">
                    <bdi>{r.bidder.email}</bdi>
                    {r.bidder.emailVerified ? null : ` · ${b.emailUnverified}`}
                  </div>
                </td>
                <td>{r.auction.title}</td>
                <td>
                  <Badge tone={TONE[r.status]}>{t.regStatus[r.status]}</Badge>
                </td>
                <td className="f-table__num">
                  <bdi>{r.biddingLimit ? formatMoney(r.biddingLimit, locale) : "—"}</bdi>
                </td>
                <td className="f-table__num">
                  <bdi>{formatShortDateTime(r.history[0]?.occurredAt ?? r.createdAt, tz(), locale)}</bdi>
                </td>
                <td>
                  <Button size="sm" variant="outline" onClick={() => (setError(null), setOpen(r))} data-testid={`review-${r.bidder.email}`}>
                    {b.review}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {open ? (
        <Dialog open onClose={() => setOpen(null)} title={`${b.detail} · ${open.bidder.name}`} closeLabel={t.lot.close} wide>
          <div className="f-split">
            <div className="f-stack">
              {error ? <Notice tone="error">{error}</Notice> : null}
              <dl className="f-kv">
                <dt>{b.cols.status}</dt>
                <dd>
                  <Badge tone={TONE[open.status]}>{t.regStatus[open.status]}</Badge>
                </dd>
                <dt>{t.auth.email}</dt>
                <dd>
                  <bdi>{open.bidder.email}</bdi>
                </dd>
                <dt>{b.cols.auction}</dt>
                <dd>{open.auction.title}</dd>
                <dt>{b.limit}</dt>
                <dd>
                  <bdi>{open.biddingLimit ? formatMoney(open.biddingLimit, locale) : b.noLimit}</bdi>
                </dd>
                {open.buyerMessage ? (
                  <>
                    <dt>{b.buyerMessage}</dt>
                    <dd>{open.buyerMessage}</dd>
                  </>
                ) : null}
                {open.staffMessage ? (
                  <>
                    <dt>{b.staffMessage}</dt>
                    <dd>{open.staffMessage}</dd>
                  </>
                ) : null}
                {open.internalNote ? (
                  <>
                    <dt>{b.internalNote}</dt>
                    <dd>{open.internalNote}</dd>
                  </>
                ) : null}
                {open.decidedBy && open.decidedAt ? (
                  <>
                    <dt>{t.lot.house}</dt>
                    <dd>{b.decidedBy(open.decidedBy.name, formatShortDateTime(open.decidedAt, tz(), locale))}</dd>
                  </>
                ) : null}
              </dl>
              {canReview && ACTIONS[open.status].length ? (
                <form className="f-form" onSubmit={(e) => e.preventDefault()} data-testid="decision-form">
                  <Field id="limit" label={`${b.limit} (${open.auction.currency})`} hint={b.limitHint}>
                    <input id="limit" name="limit" className="f-input f-input--ltr" inputMode="decimal" defaultValue={minorToInput(open.biddingLimit?.amountMinor)} />
                  </Field>
                  <Field id="staffMessage" label={b.staffMessage} hint={b.staffMessageHint}>
                    <textarea id="staffMessage" name="staffMessage" className="f-textarea" maxLength={2000} />
                  </Field>
                  <Field id="internalNote" label={b.internalNote}>
                    <textarea id="internalNote" name="internalNote" className="f-textarea" maxLength={2000} defaultValue={open.internalNote ?? ""} />
                  </Field>
                  <div className="f-form-actions">
                    {ACTIONS[open.status].map((action, i) => (
                      <Button key={action} type="button" variant={i === 0 ? "primary" : "outline"} disabled={busy} onClick={(e) => void decide(action, e.currentTarget.form!)} data-testid={`decision-${action}`}>
                        {b.actions[action]}
                      </Button>
                    ))}
                  </div>
                </form>
              ) : null}
            </div>
            <div>
              <h3 style={{ fontSize: 16, marginBlockEnd: 8 }}>{b.history}</h3>
              <ul className="f-list">
                {open.history.map((h, i) => (
                  <li key={i}>
                    <span>
                      {h.fromStatus ? `${t.regStatus[h.fromStatus]} → ` : ""}
                      <strong>{t.regStatus[h.toStatus]}</strong>
                      {h.biddingLimit ? (
                        <>
                          {" "}
                          · <bdi>{formatMoney(h.biddingLimit, locale)}</bdi>
                        </>
                      ) : null}
                      {h.note ? <div className="f-meta">{h.note}</div> : null}
                    </span>
                    <span className="f-meta">
                      {h.actorName ?? "—"} · <bdi>{formatShortDateTime(h.occurredAt, tz(), locale)}</bdi>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </Dialog>
      ) : null}
    </>
  );
}
