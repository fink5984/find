"use client";

/**
 * Phase 04.7 sale actions in the management header: duplicate the sale (a new draft — the house
 * chooses what is copied) and export the catalogue with results as CSV. Permissions are enforced
 * by the API; the buttons only mirror them.
 */
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ManageAuctionDto } from "@find/contracts";
import { Button, buttonClass, Dialog, Icon } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { api, errorMessage } from "@/lib/client-api";
import { apiPath, ws } from "@/lib/routes";
import { zonedInputToIso } from "@/lib/tz";

const PARTS = ["details", "terms", "fees", "lots", "images"] as const;
type Part = (typeof PARTS)[number];

export function AuctionActions({ locale, houseSlug, auction, canEdit }: { locale: Locale; houseSlug: string; auction: Pick<ManageAuctionDto, "slug" | "title" | "timezone">; canEdit: boolean }) {
  const t = getDictionary(locale);
  const D = t.mg.duplicate;
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copy, setCopy] = useState<Record<Part, boolean>>({ details: true, terms: true, fees: true, lots: true, images: true });

  const submit = async (form: HTMLFormElement) => {
    const data = new FormData(form);
    setBusy(true);
    setError(null);
    try {
      const created = await api.post<ManageAuctionDto>(`${apiPath.auction(houseSlug, auction.slug)}/duplicate`, {
        title: String(data.get("title") ?? "").trim(),
        startsAt: zonedInputToIso(String(data.get("startsAt") ?? ""), auction.timezone),
        copy: { ...copy, images: copy.lots && copy.images },
      });
      setOpen(false);
      router.push(ws.auction(locale, houseSlug, created.slug));
      router.refresh();
    } catch (e) {
      setError(errorMessage(e, t.codes));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="m-actions">
      <a className={buttonClass({ variant: "outline", size: "sm" })} href={`${apiPath.house(houseSlug)}/exports/auctions/${encodeURIComponent(auction.slug)}/catalogue.csv`} download data-testid="export-catalogue">
        <Icon name="external" size={14} /> {D.export}
      </a>
      {canEdit ? (
        <Button variant="outline" size="sm" onClick={() => setOpen(true)} data-testid="duplicate-auction">
          {D.open}
        </Button>
      ) : null}
      <Dialog open={open} onClose={() => setOpen(false)} title={D.title} closeLabel={D.close}>
        <form
          className="f-form"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(e.currentTarget);
          }}
        >
          <p className="f-meta">{D.lead}</p>
          <div className="f-form-grid">
            <div className="f-control">
              <label className="f-control__label" htmlFor="dup-title">
                {D.newTitle}
              </label>
              <input id="dup-title" name="title" className="f-input" required minLength={2} maxLength={200} defaultValue={`${auction.title} — ${D.copySuffix}`} />
            </div>
            <div className="f-control">
              <label className="f-control__label" htmlFor="dup-starts">
                {D.startsAt}
              </label>
              <input id="dup-starts" name="startsAt" type="datetime-local" className="f-input f-input--ltr" required />
              <small className="f-meta">{D.timezone(auction.timezone)}</small>
            </div>
          </div>
          <fieldset className="m-checks">
            <legend>{D.what}</legend>
            {PARTS.map((p) => (
              <label key={p} className="m-check">
                <input type="checkbox" checked={copy[p] && (p !== "images" || copy.lots)} disabled={p === "images" && !copy.lots} onChange={(e) => setCopy((c) => ({ ...c, [p]: e.target.checked }))} data-testid={`dup-${p}`} />
                <span>
                  <strong>{D.parts[p]}</strong>
                  <small className="f-meta">{D.partsHelp[p]}</small>
                </span>
              </label>
            ))}
          </fieldset>
          <p className="f-meta">{D.never}</p>
          {error ? (
            <p className="f-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="f-form__actions">
            <Button type="submit" disabled={busy} data-testid="duplicate-submit">
              {D.submit}
            </Button>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {D.cancel}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
