"use client";

import Link from "next/link";
import { useState } from "react";
import type { ManageInquiryDto } from "@find/contracts";
import { Badge, Button, EmptyState, Field, Notice } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { api, errorMessage } from "@/lib/client-api";
import { routes } from "@/lib/routes";

/** Buyer questions of one house: answer (the buyer is notified) or close. */
export function InquiriesManager({ locale, houseSlug, items, canRespond }: { locale: Locale; houseSlug: string; items: ManageInquiryDto[]; canRespond: boolean }) {
  const d = getDictionary(locale);
  const t = d.mg.inquiries;
  const [rows, setRows] = useState(items);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  if (!rows.length) return <EmptyState title={t.empty} />;
  const respond = async (id: string, status: "ANSWERED" | "CLOSED", reply?: string) => {
    setBusy(id);
    setError(null);
    try {
      await api.patch(`/api/v1/manage/houses/${encodeURIComponent(houseSlug)}/inquiries/${id}`, { status, ...(reply ? { reply } : {}) });
      setRows((cur) => cur.map((r) => (r.id === id ? { ...r, status, reply: reply ?? r.reply, answeredAt: status === "ANSWERED" ? new Date().toISOString() : r.answeredAt } : r)));
    } catch (e) {
      setError(errorMessage(e, d.codes));
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      {error ? <Notice tone="error">{error}</Notice> : null}
      <ul className="f-notes" data-testid="inquiries">
        {rows.map((q) => (
          <li key={q.id} data-status={q.status}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "space-between", alignItems: "center" }}>
              <span>
                {t.lot}{" "}
                <Link href={routes.lot(locale, houseSlug, q.lot.auctionSlug, q.lot.lotNumber)} target="_blank" rel="noopener noreferrer">
                  <bdi>{q.lot.lotNumber}</bdi> · {q.lot.title}
                </Link>
                <span className="f-meta"> · {q.lot.auctionTitle}</span>
              </span>
              <Badge tone={q.status === "NEW" ? "brand" : q.status === "ANSWERED" ? "positive" : "neutral"}>{t.status[q.status]}</Badge>
            </div>
            <small>
              {t.from}: {q.asker.name} · <bdi>{q.asker.email}</bdi> · {new Date(q.createdAt).toLocaleString(locale === "he" ? "he-IL" : "en-GB", { dateStyle: "short", timeStyle: "short" })}
            </small>
            <p style={{ whiteSpace: "pre-line", margin: "6px 0" }}>{q.message}</p>
            {q.reply ? (
              <p style={{ whiteSpace: "pre-line", margin: 0 }} className="f-meta">
                {t.reply}: {q.reply}
              </p>
            ) : null}
            {canRespond && q.status === "NEW" ? (
              <form
                className="f-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  const reply = String(new FormData(e.currentTarget).get("reply") ?? "").trim();
                  if (reply) void respond(q.id, "ANSWERED", reply);
                }}
              >
                <Field id={`reply-${q.id}`} label={t.reply}>
                  <textarea id={`reply-${q.id}`} name="reply" className="f-input" rows={3} maxLength={4000} required />
                </Field>
                <div style={{ display: "flex", gap: 8 }}>
                  <Button type="submit" size="sm" disabled={busy === q.id} data-testid="inquiry-answer">
                    {t.send}
                  </Button>
                  <Button type="button" size="sm" variant="outline" disabled={busy === q.id} onClick={() => void respond(q.id, "CLOSED")}>
                    {t.close}
                  </Button>
                </div>
              </form>
            ) : null}
          </li>
        ))}
      </ul>
    </>
  );
}
