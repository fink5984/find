"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ManageAuctionDto, PublicationCheckDto, PublicationEventDto } from "@find/contracts";
import { Badge, Button, buttonClass, Dialog, Field, Icon, Notice, Panel } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { formatDateTime } from "@/i18n/format";
import { api, errorMessage } from "@/lib/client-api";
import { apiPath, routes, ws } from "@/lib/routes";
import { zonedInputToIso } from "@/lib/tz";

export function PublishPanel({ locale, houseSlug, auction, check, history, canPublish }: { locale: Locale; houseSlug: string; auction: ManageAuctionDto; check: PublicationCheckDto; history: PublicationEventDto[]; canPublish: boolean }) {
  const t = getDictionary(locale);
  const p = t.publish;
  const router = useRouter();
  const base = apiPath.auction(houseSlug, auction.slug);
  const [confirm, setConfirm] = useState<null | "now" | "schedule">(null);
  const [checked, setChecked] = useState(false);
  const [when, setWhen] = useState("");
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const status = auction.publicationStatus;

  const act = async (fn: () => Promise<ManageAuctionDto>, success: (a: ManageAuctionDto) => string) => {
    setBusy(true);
    setMessage(null);
    try {
      const a = await fn();
      setMessage({ tone: "success", text: success(a) });
      setConfirm(null);
      setCancelOpen(false);
      router.refresh();
    } catch (e) {
      setMessage({ tone: "error", text: errorMessage(e, t.codes) });
    } finally {
      setBusy(false);
    }
  };

  const publish = () => {
    const publishAt = confirm === "schedule" ? zonedInputToIso(when, auction.timezone) : undefined;
    if (confirm === "schedule" && !publishAt) return setMessage({ tone: "error", text: t.codes.generic });
    void act(
      () => api.post<ManageAuctionDto>(`${base}/publish`, { confirm: true, ...(publishAt ? { publishAt } : {}) }),
      (a) => (a.publicationStatus === "SCHEDULED" && a.publishAt ? p.scheduled(formatDateTime(a.publishAt, a.timezone, locale)) : p.published),
    );
  };

  return (
    <div className="f-stack" data-testid="publish-panel">
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

      <Panel title={p.status} id="pub-status" action={<Badge tone={status === "PUBLISHED" ? "positive" : status === "SCHEDULED" ? "brand" : status === "CANCELLED" ? "negative" : "neutral"}>{t.pubStatus[status]}</Badge>}>
        <div className="f-stack" style={{ gap: 10 }}>
          {status === "SCHEDULED" && auction.publishAt ? <Notice>{p.scheduled(formatDateTime(auction.publishAt, auction.timezone, locale))}</Notice> : null}
          <div className="f-inline">
            <Link className={buttonClass({ variant: "outline", size: "sm" })} href={ws.auction(locale, houseSlug, auction.slug, "preview")}>
              <Icon name="eye" size={16} /> {p.preview}
            </Link>
            {status === "PUBLISHED" ? (
              <Link className={buttonClass({ variant: "outline", size: "sm" })} href={routes.auction(locale, houseSlug, auction.slug)} data-testid="view-public">
                {p.viewPublic}
              </Link>
            ) : null}
          </div>
        </div>
      </Panel>

      <Panel title={p.check} id="pub-check">
        {check.canPublish ? <Notice tone="success">{p.ready}</Notice> : <Notice tone="error">{p.blocked}</Notice>}
        {check.issues.length ? (
          <ul className="f-list" style={{ marginBlockStart: 10 }} data-testid="pub-issues">
            {check.issues.map((i, k) => (
              <li key={k}>
                <span>
                  {p.issues[i.code] ?? i.code}
                  {i.lotNumber ? (
                    <>
                      {" "}
                      · <bdi>{t.common.lot(i.lotNumber)}</bdi>
                    </>
                  ) : null}
                </span>
                <Badge tone={i.severity === "error" ? "negative" : "neutral"}>{i.severity === "error" ? p.error : p.warning}</Badge>
              </li>
            ))}
          </ul>
        ) : null}
        {(status === "DRAFT" || status === "SCHEDULED") && check.draftLotCount ? <p className="f-meta" style={{ marginBlockStart: 10 }}>{p.lots(check.draftLotCount, check.publishableLotCount)}</p> : null}
        {canPublish ? (
          <div className="f-form-actions" style={{ marginBlockStart: 14 }}>
            {status === "DRAFT" || status === "SCHEDULED" ? (
              <>
                <Button disabled={!check.canPublish || busy} onClick={() => (setChecked(false), setConfirm("now"))} data-testid="publish-now">
                  {p.now}
                </Button>
                {status === "DRAFT" ? (
                  <Button variant="outline" disabled={!check.canPublish || busy} onClick={() => (setChecked(false), setConfirm("schedule"))}>
                    {p.schedule}
                  </Button>
                ) : null}
              </>
            ) : null}
            {status === "SCHEDULED" || status === "PUBLISHED" ? (
              <Button variant="outline" disabled={busy} onClick={() => void act(() => api.post<ManageAuctionDto>(`${base}/unpublish`, {}), () => t.account.saved)}>
                {p.unpublish}
              </Button>
            ) : null}
            {status === "SCHEDULED" || status === "PUBLISHED" ? (
              <Button variant="outline" disabled={busy} onClick={() => setCancelOpen(true)}>
                {p.cancel}
              </Button>
            ) : null}
            {status === "CANCELLED" || (status === "PUBLISHED" && auction.runState === "CLOSED") ? (
              <Button variant="outline" disabled={busy} onClick={() => void act(() => api.post<ManageAuctionDto>(`${base}/archive`, {}), () => t.account.saved)}>
                {p.archive}
              </Button>
            ) : null}
          </div>
        ) : null}
        {status === "PUBLISHED" ? <p className="f-meta" style={{ marginBlockStart: 8 }}>{p.unpublishHint}</p> : null}
      </Panel>

      <Panel title={p.history} id="pub-history">
        {history.length ? (
          <ul className="f-list">
            {history.map((h, i) => (
              <li key={i}>
                <span>
                  {t.pubStatus[h.fromStatus]} → <strong>{t.pubStatus[h.toStatus]}</strong>
                  {h.note ? <span className="f-meta"> · {h.note}</span> : null}
                </span>
                <span className="f-meta">
                  {h.actor ? p.by(h.actor.name) : p.system} · <bdi>{formatDateTime(h.occurredAt, auction.timezone, locale)}</bdi>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="f-muted">{p.noHistory}</p>
        )}
      </Panel>

      <Dialog open={confirm !== null} onClose={() => setConfirm(null)} title={p.confirmTitle} closeLabel={t.lot.close}>
        <div className="f-stack">
          <p className="f-muted">{p.confirmBody}</p>
          {confirm === "schedule" ? (
            <Field id="publish-at" label={`${p.scheduleAt} (${auction.timezone})`} required>
              <input id="publish-at" type="datetime-local" className="f-input f-input--ltr" value={when} onChange={(e) => setWhen(e.target.value)} required />
            </Field>
          ) : null}
          <label className="f-checkbox">
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} data-testid="publish-confirm-check" />
            <span>{p.confirmCheck}</span>
          </label>
          <div className="f-form-actions">
            <Button disabled={!checked || busy || (confirm === "schedule" && !when)} onClick={publish} data-testid="publish-confirm">
              {confirm === "schedule" ? p.schedule : p.now}
            </Button>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              {t.ws.cancel}
            </Button>
          </div>
        </div>
      </Dialog>

      <Dialog open={cancelOpen} onClose={() => setCancelOpen(false)} title={p.cancel} closeLabel={t.lot.close}>
        <div className="f-stack">
          <Field id="cancel-reason" label={p.cancelReason} required>
            <textarea id="cancel-reason" className="f-textarea" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required />
          </Field>
          <div className="f-form-actions">
            <Button disabled={!reason.trim() || busy} onClick={() => void act(() => api.post<ManageAuctionDto>(`${base}/cancel`, { note: reason.trim() }), () => t.account.saved)}>
              {p.cancel}
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
