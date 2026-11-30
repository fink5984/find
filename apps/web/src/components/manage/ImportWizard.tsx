"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { IMPORT_FIELDS, REQUIRED_IMPORT_FIELDS, type ImportMapping, type ImportPreviewDto, type ImportSummaryDto, type ImportUploadDto } from "@find/contracts";
import { Badge, Button, buttonClass, Field, Icon, Notice, Panel } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { formatMoney } from "@/i18n/format";
import { api, errorMessage } from "@/lib/client-api";
import { apiPath, ws } from "@/lib/routes";

export function ImportWizard({ locale, houseSlug, auctionSlug, canImport }: { locale: Locale; houseSlug: string; auctionSlug: string; canImport: boolean }) {
  const t = getDictionary(locale);
  const im = t.importer;
  const base = `${apiPath.auction(houseSlug, auctionSlug)}/imports`;
  const [upload, setUpload] = useState<ImportUploadDto | null>(null);
  const [mapping, setMapping] = useState<ImportMapping>({});
  const [onDuplicate, setOnDuplicate] = useState<"skip" | "update_drafts">("skip");
  const [preview, setPreview] = useState<ImportPreviewDto | null>(null);
  const [summary, setSummary] = useState<ImportSummaryDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e, t.codes));
    } finally {
      setBusy(false);
    }
  };

  const onUpload = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const file = (e.currentTarget.elements.namedItem("file") as HTMLInputElement).files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    void run(async () => {
      const res = await api.post<ImportUploadDto>(base, fd);
      setUpload(res);
      setMapping(res.suggestedMapping);
      setPreview(null);
      setSummary(null);
    });
  };

  const validate = () =>
    void run(async () => {
      if (!upload) return;
      setPreview(await api.put<ImportPreviewDto>(`${base}/${upload.importId}/mapping`, { mapping, onDuplicate }));
    });

  const commit = () =>
    void run(async () => {
      if (!upload) return;
      setSummary(await api.post<ImportSummaryDto>(`${base}/${upload.importId}/commit`, {}));
    });

  const reset = () => {
    setUpload(null);
    setPreview(null);
    setSummary(null);
    setMapping({});
  };

  if (!canImport) return <Notice tone="warning">{t.codes.PERMISSION_DENIED}</Notice>;

  return (
    <div className="f-stack" data-testid="import-wizard">
      <p className="f-muted">{im.lead}</p>
      <Notice>{im.bidspirit}</Notice>
      {error ? <Notice tone="error">{error}</Notice> : null}

      {summary ? (
        <Panel title={im.step3} id="import-done">
          <Notice tone="success">
            <span data-testid="import-summary">{im.done(summary.created, summary.updated, summary.skipped, summary.failed)}</span>
          </Notice>
          <div className="f-form-actions" style={{ marginBlockStart: 14 }}>
            <Link className={buttonClass()} href={ws.auction(locale, houseSlug, auctionSlug, "catalog")}>
              {im.toCatalog}
            </Link>
            <Button variant="outline" onClick={reset}>
              {im.another}
            </Button>
          </div>
        </Panel>
      ) : null}

      {!upload && !summary ? (
        <Panel title={im.step1} id="import-step1">
          <form className="f-form" onSubmit={onUpload}>
            <Field id="import-file" label={im.choose} required>
              <input id="import-file" name="file" type="file" className="f-input" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required />
            </Field>
            <div className="f-form-actions">
              <Button type="submit" disabled={busy} data-testid="import-upload">
                <Icon name="upload" size={17} /> {busy ? t.auth.working : im.upload}
              </Button>
              <a className="f-textbtn" href={`${apiPath.house(houseSlug)}/imports/template.xlsx`} download>
                {im.template}
              </a>
              <a className="f-textbtn" href={`${apiPath.house(houseSlug)}/imports/template.csv`} download>
                {im.templateCsv}
              </a>
            </div>
          </form>
        </Panel>
      ) : null}

      {upload && !summary ? (
        <Panel title={im.step2} id="import-step2">
          <p className="f-meta" style={{ marginBlockEnd: 10 }}>
            <bdi>{upload.filename}</bdi> · {im.detected(upload.rowCount, upload.headerRowIndex + 1)}
          </p>
          {upload.repeatOf ? <Notice tone="warning">{im.repeat}</Notice> : null}
          <div className="f-tablewrap" style={{ marginBlock: 12 }}>
            <table className="f-table">
              <thead>
                <tr>
                  {upload.headers.map((h, i) => (
                    <th key={i} scope="col">
                      <bdi>{h || `#${i + 1}`}</bdi>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {upload.sampleRows.slice(0, 3).map((r, i) => (
                  <tr key={i}>
                    {upload.headers.map((_, j) => (
                      <td key={j} style={{ maxInlineSize: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {r[j]}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="f-form-grid f-form-grid--3" data-testid="mapping">
            {IMPORT_FIELDS.map((field) => (
              <Field key={field} id={`map-${field}`} label={im.fields[field]} required={REQUIRED_IMPORT_FIELDS.includes(field)}>
                <select
                  id={`map-${field}`}
                  className="f-select-input"
                  value={mapping[field] ?? ""}
                  onChange={(e) => {
                    setPreview(null);
                    setMapping({ ...mapping, [field]: e.target.value === "" ? null : Number(e.target.value) });
                  }}
                >
                  <option value="">{im.notMapped}</option>
                  {upload.headers.map((h, i) => (
                    <option key={i} value={i}>
                      {h || `#${i + 1}`}
                    </option>
                  ))}
                </select>
              </Field>
            ))}
          </div>
          <fieldset className="f-fieldset" style={{ marginBlockStart: 16 }}>
            <legend>{im.onDuplicate}</legend>
            <div className="f-stack" style={{ gap: 8 }}>
              <label className="f-checkbox">
                <input type="radio" name="dup" checked={onDuplicate === "skip"} onChange={() => (setOnDuplicate("skip"), setPreview(null))} />
                <span>{im.dupSkip}</span>
              </label>
              <label className="f-checkbox">
                <input type="radio" name="dup" checked={onDuplicate === "update_drafts"} onChange={() => (setOnDuplicate("update_drafts"), setPreview(null))} />
                <span>{im.dupUpdate}</span>
              </label>
            </div>
          </fieldset>
          <div className="f-form-actions" style={{ marginBlockStart: 16 }}>
            <Button onClick={validate} disabled={busy} data-testid="import-validate">
              {busy && !preview ? t.auth.working : im.validate}
            </Button>
            <Button variant="outline" onClick={reset}>
              {t.ws.cancel}
            </Button>
          </div>
        </Panel>
      ) : null}

      {preview && !summary ? (
        <Panel title={im.step3} id="import-step3">
          <p data-testid="import-preview-summary">
            <strong>{im.summary(preview.validRows, preview.invalidRows, preview.emptyRows)}</strong>
          </p>
          <ul className="f-list" style={{ marginBlock: 8 }}>
            <li>{im.willCreate(preview.newLots)}</li>
            {preview.willUpdate ? <li>{im.willUpdate(preview.willUpdate)}</li> : null}
            {preview.willSkip ? <li>{im.willSkip(preview.willSkip)}</li> : null}
          </ul>
          {preview.issues.length ? (
            <>
              <h3 style={{ fontSize: 15, marginBlock: "12px 8px" }}>{im.issues}</h3>
              <div className="f-tablewrap" style={{ maxBlockSize: 280, overflowY: "auto" }}>
                <table className="f-table">
                  <thead>
                    <tr>
                      <th scope="col">{im.row}</th>
                      <th scope="col">{im.field}</th>
                      <th scope="col">{t.publish.error}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.issues.slice(0, 200).map((issue, i) => (
                      <tr key={i}>
                        <td className="f-table__num">
                          <bdi>{issue.row}</bdi>
                        </td>
                        <td>{issue.field ? im.fields[issue.field] : "—"}</td>
                        <td>
                          {t.codes[issue.code] ?? issue.code}
                          {issue.value ? (
                            <>
                              {" "}
                              · <bdi>{issue.value}</bdi>
                            </>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}
          <div className="f-tablewrap" style={{ marginBlockStart: 12 }}>
            <table className="f-table">
              <thead>
                <tr>
                  <th scope="col">{im.row}</th>
                  <th scope="col">{im.fields.lotNumber}</th>
                  <th scope="col">{im.fields.title}</th>
                  <th scope="col">{im.fields.startingPrice}</th>
                  <th scope="col">{t.ws.columns.status}</th>
                </tr>
              </thead>
              <tbody>
                {preview.preview.map((r) => (
                  <tr key={r.row}>
                    <td className="f-table__num">
                      <bdi>{r.row}</bdi>
                    </td>
                    <td>
                      <bdi>{r.lotNumber}</bdi>
                    </td>
                    <td>{r.title}</td>
                    <td className="f-table__num">
                      <bdi>{r.startingPrice ? formatMoney(r.startingPrice, locale) : "—"}</bdi>
                    </td>
                    <td>
                      <Badge tone={r.action === "error" ? "negative" : r.action === "create" ? "positive" : "neutral"}>{im.actions[r.action]}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="f-form-actions" style={{ marginBlockStart: 16 }}>
            <Button onClick={commit} disabled={busy || preview.validRows === 0} data-testid="import-commit">
              {busy ? im.committing : im.commit}
            </Button>
          </div>
        </Panel>
      ) : null}
    </div>
  );
}
