"use client";

/**
 * Small, reusable administration building blocks (Phase 04.5). Every action calls the API; the
 * server enforces permissions, validation and audit. After success the page data is refreshed
 * from the server — the browser never assumes a change happened.
 */
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { PageDto, SettingEntryDto, SettingHistoryDto, SettingValue } from "@find/contracts";
import { Badge, Button, Dialog, Field, Notice } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { api, ClientApiError } from "@/lib/client-api";

type T = ReturnType<typeof getDictionary>;

export interface FieldSpec {
  name: string;
  label: string;
  type?: "text" | "number" | "email" | "select" | "checkbox" | "textarea" | "datetime" | "password";
  options?: { value: string; label: string }[];
  required?: boolean;
  initial?: string | boolean | number | null;
  ltr?: boolean;
  hint?: string;
  /** Request conversion (declarative so server components can pass field specs to these client components). */
  as?: "string" | "number" | "nullable" | "iso";
}

/** Builds the JSON body from the field values (no functions cross the server/client boundary). */
function buildBody(fields: FieldSpec[], values: Record<string, string | boolean>, extra?: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const f of fields) {
    const v = values[f.name];
    if (f.type === "checkbox") body[f.name] = Boolean(v);
    else if (f.as === "number") body[f.name] = v === "" || v === undefined ? undefined : Number(v);
    else if (f.as === "nullable") body[f.name] = v === "" || v === undefined ? null : String(v);
    else if (f.as === "iso") body[f.name] = typeof v === "string" && v ? new Date(v).toISOString() : null;
    else body[f.name] = v;
  }
  return { ...body, ...(extra ?? {}) };
}

function errorText(t: T, e: unknown): string {
  if (e instanceof ClientApiError) return t.codes[e.code] ?? (e.details[0] ? `${e.details[0].field}: ${t.codes[e.details[0].issue] ?? e.details[0].issue}` : t.codes.generic);
  return t.codes.generic;
}

function initialValues(fields: FieldSpec[]): Record<string, string | boolean> {
  return Object.fromEntries(fields.map((f) => [f.name, f.type === "checkbox" ? Boolean(f.initial) : f.initial === null || f.initial === undefined ? "" : String(f.initial)]));
}

function Inputs({ fields, values, set, idPrefix }: { fields: FieldSpec[]; values: Record<string, string | boolean>; set: (n: string, v: string | boolean) => void; idPrefix: string }) {
  return (
    <>
      {fields.map((f) => {
        const id = `${idPrefix}-${f.name}`;
        if (f.type === "checkbox") {
          return (
            <label key={f.name} className="f-checkbox">
              <input id={id} type="checkbox" checked={Boolean(values[f.name])} onChange={(e) => set(f.name, e.target.checked)} /> {f.label}
            </label>
          );
        }
        return (
          <Field key={f.name} id={id} label={f.label} hint={f.hint} required={f.required}>
            {f.type === "select" ? (
              <select id={id} className="f-select-input" value={String(values[f.name] ?? "")} onChange={(e) => set(f.name, e.target.value)} required={f.required}>
                {(f.options ?? []).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : f.type === "textarea" ? (
              <textarea id={id} className="f-textarea" rows={4} value={String(values[f.name] ?? "")} onChange={(e) => set(f.name, e.target.value)} required={f.required} />
            ) : (
              <input id={id} className={f.ltr || f.type === "number" || f.type === "email" ? "f-input f-input--ltr" : "f-input"} type={f.type === "datetime" ? "datetime-local" : (f.type ?? "text")} value={String(values[f.name] ?? "")} onChange={(e) => set(f.name, e.target.value)} required={f.required} autoComplete={f.type === "password" ? "current-password" : undefined} />
            )}
          </Field>
        );
      })}
    </>
  );
}

/** A form that submits its fields (after `transform`) to one endpoint, then refreshes the page. */
export function QuickForm({ locale, fields, method = "POST", path, submitLabel, extra, testId, inline = false }: { locale: Locale; fields: FieldSpec[]; method?: "POST" | "PUT" | "PATCH"; path: string; submitLabel: string; extra?: Record<string, unknown>; testId?: string; inline?: boolean }) {
  const t = getDictionary(locale);
  const router = useRouter();
  const [values, setValues] = useState(() => initialValues(fields));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const body = buildBody(fields, values, extra);
      if (method === "POST") await api.post(path, body);
      else if (method === "PUT") await api.put(path, body);
      else await api.patch(path, body);
      setMsg({ tone: "success", text: t.adm.saved });
      router.refresh();
    } catch (err) {
      setMsg({ tone: "error", text: errorText(t, err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className={inline ? "f-inline" : "f-form-grid"} onSubmit={(e) => void submit(e)} data-testid={testId}>
      <Inputs fields={fields} values={values} set={(n, v) => setValues((cur) => ({ ...cur, [n]: v }))} idPrefix={testId ?? path} />
      <div className="f-form-actions">
        <Button type="submit" disabled={busy}>
          {submitLabel}
        </Button>
      </div>
      {msg ? (
        <Notice tone={msg.tone}>
          <span role="status">{msg.text}</span>
        </Notice>
      ) : null}
    </form>
  );
}

/** A button for one server action; optional fields (reason, password) are asked in a dialog. */
export function ActionButton({ locale, label, path, method = "POST", fields, confirmText, variant = "outline", extra, testId }: { locale: Locale; label: string; path: string; method?: "POST" | "DELETE" | "PATCH" | "PUT"; fields?: FieldSpec[]; confirmText?: string; variant?: "primary" | "outline" | "soft"; extra?: Record<string, unknown>; testId?: string }) {
  const t = getDictionary(locale);
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState(() => initialValues(fields ?? []));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      const body = buildBody(fields ?? [], values, extra);
      if (method === "DELETE") await api.del(path);
      else if (method === "PATCH") await api.patch(path, body);
      else if (method === "PUT") await api.put(path, body);
      else await api.post(path, body);
      setOpen(false);
      router.refresh();
    } catch (e) {
      setErr(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };
  const needsDialog = Boolean(fields?.length || confirmText);
  return (
    <>
      <Button size="sm" variant={variant} disabled={busy} onClick={() => (needsDialog ? setOpen(true) : void run())} data-testid={testId}>
        {label}
      </Button>
      {err && !open ? <span className="f-control__error">{err}</span> : null}
      {needsDialog ? (
        <Dialog open={open} onClose={() => setOpen(false)} title={label} closeLabel={t.adm.cancel}>
          {confirmText ? <p>{confirmText}</p> : null}
          <div className="f-form-grid">
            <Inputs fields={fields ?? []} values={values} set={(n, v) => setValues((cur) => ({ ...cur, [n]: v }))} idPrefix={`${testId ?? label}-dlg`} />
          </div>
          {err ? <Notice tone="error">{err}</Notice> : null}
          <div className="f-form-actions">
            <Button onClick={() => void run()} disabled={busy} data-testid={testId ? `${testId}-confirm` : undefined}>
              {t.adm.confirm}
            </Button>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t.adm.cancel}
            </Button>
          </div>
        </Dialog>
      ) : null}
    </>
  );
}

/** Multipart upload of one image file (validated and re-encoded by the API). */
export function UploadButton({ locale, label, path, accept = "image/*", testId }: { locale: Locale; label: string; path: string; accept?: string; testId?: string }) {
  const t = getDictionary(locale);
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <label className="f-inline">
      <span className="f-btn f-btn--outline f-btn--sm">{busy ? "…" : label}</span>
      <input
        type="file"
        accept={accept}
        className="f-visually-hidden"
        data-testid={testId}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          const form = new FormData();
          form.append("file", file);
          setBusy(true);
          setErr(null);
          try {
            await api.post(path, form);
            router.refresh();
          } catch (x) {
            setErr(errorText(t, x));
          } finally {
            setBusy(false);
            e.target.value = "";
          }
        }}
      />
      {err ? <span className="f-control__error">{err}</span> : null}
    </label>
  );
}

function displayValue(v: SettingValue, t: T): string {
  if (v === null || v === undefined) return t.adm.settings.none;
  if (typeof v === "boolean") return v ? t.adm.yes : t.adm.no;
  if (Array.isArray(v)) return v.join(", ");
  if (typeof v === "object") return `${v.amountMinor} ${v.currency}`;
  return String(v);
}

/** Typed settings editor: one control per registered setting, grouped; versioned saves. */
export function SettingsEditor({ locale, url, historyUrl, groups, refs, extra }: { locale: Locale; url: string; historyUrl?: string; groups?: readonly string[]; refs?: Record<string, { value: string; label: string }[]>; extra?: ReactNode }) {
  const t = getDictionary(locale);
  const S = t.adm.settings;
  const [entries, setEntries] = useState<SettingEntryDto[] | null>(null);
  const [draft, setDraft] = useState<Record<string, SettingValue>>({});
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState<{ tone: "success" | "error" | "warning"; text: string } | null>(null);
  const [history, setHistory] = useState<SettingHistoryDto[] | null>(null);

  const load = useCallback(async () => {
    setEntries(await api.get<SettingEntryDto[]>(url));
    setDraft({});
  }, [url]);
  useEffect(() => {
    // Deferred to a callback: state is only set when the request settles (no synchronous setState in the effect).
    const id = window.setTimeout(() => {
      void load().catch((e: unknown) => setMsg({ tone: "error", text: errorText(t, e) }));
    }, 0);
    return () => window.clearTimeout(id);
  }, [load, t]);

  const save = async (changes: { key: string; value?: SettingValue; reset?: boolean; expectedVersion: number }[]) => {
    setMsg(null);
    try {
      await api.put(url, { changes, reason: reason.trim() || null });
      setMsg({ tone: "success", text: t.adm.saved });
      setReason("");
      await load();
    } catch (e) {
      if (e instanceof ClientApiError && (e.code === "SETTING_VERSION_CONFLICT" || e.code === "VERSION_CONFLICT")) {
        setMsg({ tone: "warning", text: S.conflict });
        await load();
      } else setMsg({ tone: "error", text: errorText(t, e) });
    }
  };

  if (!entries) return <Notice tone="info">…</Notice>;
  const shown = entries.filter((e) => !groups || groups.includes(e.group));
  const byGroup = new Map<string, SettingEntryDto[]>();
  for (const e of shown) byGroup.set(e.group, [...(byGroup.get(e.group) ?? []), e]);
  const dirty = Object.keys(draft);

  const control = (e: SettingEntryDto) => {
    const id = `setting-${e.key}`;
    const v = e.key in draft ? draft[e.key]! : e.value;
    const set = (nv: SettingValue) => setDraft((d) => ({ ...d, [e.key]: nv }));
    const ty = e.type;
    if (!e.editable) return <span>{displayValue(e.value, t)}</span>;
    switch (ty.kind) {
      case "boolean":
        return <input id={id} type="checkbox" checked={Boolean(v)} onChange={(x) => set(x.target.checked)} />;
      case "int":
        return <input id={id} className="f-input f-input--ltr" inputMode="numeric" value={v === null ? "" : String(v)} onChange={(x) => set(x.target.value === "" ? (ty.nullable ? null : 0) : Number(x.target.value.replace(/[^0-9]/g, "")))} />;
      case "enum":
        return (
          <select id={id} className="f-select-input" value={String(v ?? "")} onChange={(x) => set(x.target.value)}>
            {ty.values.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        );
      case "enumList":
        return (
          <span className="f-inline" id={id}>
            {ty.values.map((o) => (
              <label key={o} className="f-checkbox">
                <input type="checkbox" checked={Array.isArray(v) && v.includes(o)} onChange={(x) => set(x.target.checked ? [...((v as string[]) ?? []), o] : ((v as string[]) ?? []).filter((y) => y !== o))} /> {o}
              </label>
            ))}
          </span>
        );
      case "ref":
        return (
          <select id={id} className="f-select-input" value={String(v ?? "")} onChange={(x) => set(x.target.value || null)}>
            <option value="">{S.none}</option>
            {(refs?.[ty.ref] ?? []).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        );
      case "money": {
        const m = (v as { amountMinor: string; currency: string } | null) ?? null;
        return (
          <span className="f-inline">
            <input id={id} className="f-input f-input--ltr" inputMode="numeric" placeholder="minor units" value={m?.amountMinor ?? ""} onChange={(x) => set(x.target.value ? { amountMinor: x.target.value.replace(/[^0-9]/g, ""), currency: m?.currency ?? "ILS" } : null)} />
            <select aria-label="currency" className="f-select-input" value={m?.currency ?? "ILS"} onChange={(x) => m && set({ ...m, currency: x.target.value })}>
              {["ILS", "USD", "EUR", "GBP"].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </span>
        );
      }
      default:
        return ty.format === "multiline" ? (
          <textarea id={id} className="f-textarea" rows={3} value={String(v ?? "")} onChange={(x) => set(x.target.value === "" && ty.nullable ? null : x.target.value)} />
        ) : (
          <input id={id} className={ty.format ? "f-input f-input--ltr" : "f-input"} value={String(v ?? "")} onChange={(x) => set(x.target.value === "" && ty.nullable ? null : x.target.value)} />
        );
    }
  };

  return (
    <div className="f-stack" data-testid="settings-editor">
      {msg ? (
        <Notice tone={msg.tone}>
          <span role="status" data-testid="settings-message">
            {msg.text}
          </span>
        </Notice>
      ) : null}
      {extra}
      {[...byGroup.entries()].map(([group, list]) => (
        <fieldset key={group} className="f-fieldset" data-group={group}>
          <legend>{S.groups[group] ?? group}</legend>
          <div className="f-tablewrap">
            <table className="f-table">
              <tbody>
                {list.map((e) => (
                  <tr key={e.key} data-key={e.key}>
                    <th scope="row">
                      <label htmlFor={`setting-${e.key}`}>
                        <bdi>{e.key}</bdi>
                      </label>
                      <div className="f-meta">
                        {S.applies[e.application]} · {S.source[e.source]}
                        {e.updatedBy ? ` · ${e.updatedBy.name}` : ""}
                      </div>
                      {e.restricted ? <Badge tone="negative">{S.restricted}</Badge> : null}
                    </th>
                    <td>{control(e)}</td>
                    <td>
                      {e.editable && e.source === (url.includes("/admin/settings") ? "PLATFORM" : "HOUSE") ? (
                        <Button size="sm" variant="soft" onClick={() => void save([{ key: e.key, reset: true, expectedVersion: e.version }])}>
                          {S.reset}
                        </Button>
                      ) : !e.editable ? (
                        <span className="f-meta">{S.readOnly}</span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </fieldset>
      ))}
      <div className="f-inline">
        <label className="f-visually-hidden" htmlFor="settings-reason">
          {t.adm.reason}
        </label>
        <input id="settings-reason" className="f-input" placeholder={t.adm.reason} value={reason} onChange={(e) => setReason(e.target.value)} />
        <Button disabled={!dirty.length} onClick={() => void save(dirty.map((key) => ({ key, value: draft[key]!, expectedVersion: entries.find((x) => x.key === key)!.version })))} data-testid="settings-save">
          {t.adm.save}
        </Button>
        {historyUrl ? (
          <Button variant="soft" onClick={() => void api.get<PageDto<SettingHistoryDto>>(`${historyUrl}?pageSize=50`).then((p) => setHistory(p.items))}>
            {S.history}
          </Button>
        ) : null}
      </div>
      {history ? (
        <div className="f-tablewrap">
          <table className="f-table" data-testid="settings-history">
            <tbody>
              {history.map((h) => (
                <tr key={h.id}>
                  <td>{new Date(h.createdAt).toLocaleString(locale === "he" ? "he-IL" : "en-GB")}</td>
                  <td>
                    <bdi>{h.key}</bdi>
                  </td>
                  <td>
                    <bdi>{h.reset ? S.reset : `${displayValue(h.previousValue ?? null, t)} → ${displayValue(h.newValue ?? null, t)}`}</bdi>
                  </td>
                  <td>{h.actor?.name ?? ""}</td>
                  <td>{h.reason ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
