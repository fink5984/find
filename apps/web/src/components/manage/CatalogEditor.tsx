"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { parseDecimalToMinor, type BulkResultDto, type CategoryDto, type ManageLotDto, type MediaAssetDto, type PageDto } from "@find/contracts";
import { Art, Badge, Button, buttonClass, Dialog, Field, Icon, Notice } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { formatEstimate, formatMoney } from "@/i18n/format";
import { api, ClientApiError, errorMessage, minorToInput } from "@/lib/client-api";
import { apiPath, ws } from "@/lib/routes";

type Filter = "all" | "draft" | "published" | "noimg";

export function CatalogEditor({ locale, houseSlug, auctionSlug, currency, canEdit }: { locale: Locale; houseSlug: string; auctionSlug: string; currency: string; canEdit: boolean }) {
  const t = getDictionary(locale);
  const c = t.catalog;
  const base = `${apiPath.auction(houseSlug, auctionSlug)}/lots`;
  const [lots, setLots] = useState<ManageLotDto[] | null>(null);
  const [categories, setCategories] = useState<CategoryDto[]>([]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [view, setView] = useState<"table" | "grid">("table");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<ManageLotDto | "new" | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [bulkAction, setBulkAction] = useState("set_category");
  const [bulkCategory, setBulkCategory] = useState("");

  /** Loads the whole catalogue (paged) so search, filters and ordering work instantly client-side. */
  const fetchAll = useCallback(async (): Promise<ManageLotDto[]> => {
    const all: ManageLotDto[] = [];
    for (let page = 1; ; page++) {
      const res = await api.get<PageDto<ManageLotDto>>(`${base}?pageSize=200&page=${page}`);
      all.push(...res.items);
      if (page >= res.totalPages) break;
    }
    return all;
  }, [base]);
  const load = useCallback(() => fetchAll().then(setLots), [fetchAll]);

  useEffect(() => {
    let active = true;
    fetchAll()
      .then((all) => active && setLots(all))
      .catch((e: unknown) => active && setMessage({ tone: "error", text: errorMessage(e, t.codes) }));
    api
      .get<CategoryDto[]>("/api/v1/categories")
      .then((c) => active && setCategories(c))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [fetchAll, t.codes]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (lots ?? []).filter((l) => {
      if (filter === "draft" && l.publicationStatus !== "DRAFT") return false;
      if (filter === "published" && l.publicationStatus !== "PUBLISHED") return false;
      if (filter === "noimg" && l.images.length > 0) return false;
      if (!q) return true;
      return l.title.toLowerCase().includes(q) || l.lotNumber.toLowerCase() === q || (l.externalRef ?? "").toLowerCase().includes(q) || l.tags.some((tag) => tag.toLowerCase() === q);
    });
  }, [lots, query, filter]);

  const replaceLot = (lot: ManageLotDto) => setLots((prev) => (prev ?? []).map((l) => (l.id === lot.id ? lot : l)));
  const fail = (e: unknown) => setMessage({ tone: "error", text: errorMessage(e, t.codes) });

  /* inline edits ------------------------------------------------------ */
  const inlinePatch = async (lot: ManageLotDto, patch: Record<string, unknown>) => {
    try {
      replaceLot(await api.patch<ManageLotDto>(`${base}/${lot.id}`, { ...patch, expectedUpdatedAt: lot.updatedAt }));
      setMessage(null);
    } catch (e) {
      fail(e);
      if (e instanceof ClientApiError && e.code === "STALE_WRITE") void load();
      else replaceLot({ ...lot }); // re-render to restore the previous value
    }
  };

  /* order ------------------------------------------------------------- */
  const move = async (lot: ManageLotDto, delta: -1 | 1) => {
    const ordered = [...(lots ?? [])].sort((a, b) => a.sortOrder - b.sortOrder);
    const i = ordered.findIndex((l) => l.id === lot.id);
    const j = i + delta;
    if (j < 0 || j >= ordered.length) return;
    [ordered[i], ordered[j]] = [ordered[j]!, ordered[i]!];
    try {
      await api.put(`${base}/order`, { ids: ordered.map((l) => l.id) });
      await load();
    } catch (e) {
      fail(e);
    }
  };

  /* bulk -------------------------------------------------------------- */
  const runBulk = async () => {
    if (!selected.size) return;
    if (bulkAction === "delete" && !window.confirm(c.deleteLotConfirm)) return;
    try {
      const res = await api.post<BulkResultDto>(`${base}/bulk`, { lotIds: [...selected], action: bulkAction, ...(bulkAction === "set_category" ? { categorySlug: bulkCategory || null } : {}) });
      setMessage({ tone: "success", text: c.bulkResult(res.updated, res.skipped.length) });
      setSelected(new Set());
      await load();
    } catch (e) {
      fail(e);
    }
  };

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  if (!lots) return <p className="f-muted">{t.a11y.loading}</p>;

  return (
    <div className="f-stack" data-testid="catalog-editor">
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

      <div className="f-toolbar-row">
        <input className="f-input f-grow" type="search" placeholder={c.search} aria-label={c.search} value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className="f-segmented" role="group" aria-label={c.title}>
          {(["all", "draft", "published", "noimg"] as const).map((k) => (
            <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)}>
              {{ all: c.filterAll, draft: c.filterDraft, published: c.filterPublished, noimg: c.filterNoImages }[k]}
            </button>
          ))}
        </div>
        <div className="f-segmented" role="group" aria-label={`${c.table} / ${c.grid}`}>
          <button type="button" aria-pressed={view === "table"} onClick={() => setView("table")}>
            {c.table}
          </button>
          <button type="button" aria-pressed={view === "grid"} onClick={() => setView("grid")}>
            {c.grid}
          </button>
        </div>
        {canEdit ? (
          <Button onClick={() => setEditing("new")} data-testid="add-lot">
            <Icon name="plus" size={17} /> {c.addLot}
          </Button>
        ) : null}
      </div>

      {canEdit && selected.size ? (
        <div className="f-panel f-panel--warm f-inline" role="region" aria-label={c.bulk}>
          <strong>{c.selected(selected.size)}</strong>
          <label className="f-visually-hidden" htmlFor="bulk-action">
            {c.bulk}
          </label>
          <select id="bulk-action" className="f-select-input" style={{ inlineSize: "auto" }} value={bulkAction} onChange={(e) => setBulkAction(e.target.value)}>
            <option value="set_category">{c.bulkCategory}</option>
            <option value="publish">{c.bulkPublish}</option>
            <option value="unpublish">{c.bulkUnpublish}</option>
            <option value="withdraw">{c.bulkWithdraw}</option>
            <option value="delete">{c.bulkDelete}</option>
          </select>
          {bulkAction === "set_category" ? (
            <select className="f-select-input" style={{ inlineSize: "auto" }} aria-label={c.category} value={bulkCategory} onChange={(e) => setBulkCategory(e.target.value)}>
              <option value="">{c.noCategory}</option>
              {categories.map((cat) => (
                <option key={cat.slug} value={cat.slug}>
                  {cat.name[locale]}
                </option>
              ))}
            </select>
          ) : null}
          <Button size="sm" onClick={() => void runBulk()}>
            {c.apply}
          </Button>
        </div>
      ) : null}

      {lots.length === 0 ? (
        <div className="f-state">
          <p>{c.empty}</p>
          <div className="f-state__actions">
            <Link className={buttonClass({ size: "sm" })} href={ws.auction(locale, houseSlug, auctionSlug, "import")}>
              {c.importCta}
            </Link>
            <Link className={buttonClass({ size: "sm", variant: "outline" })} href={ws.auction(locale, houseSlug, auctionSlug, "media")}>
              {c.mediaCta}
            </Link>
          </div>
        </div>
      ) : view === "table" ? (
        <>
          {canEdit ? <p className="f-meta">{c.inlineHint}</p> : null}
          <div className="f-tablewrap">
            <table className="f-table" data-testid="lots-table">
              <thead>
                <tr>
                  {canEdit ? (
                    <th scope="col">
                      <input
                        type="checkbox"
                        aria-label={c.selectAll}
                        checked={visible.length > 0 && visible.every((l) => selected.has(l.id))}
                        onChange={(e) => setSelected(e.target.checked ? new Set(visible.map((l) => l.id)) : new Set())}
                      />
                    </th>
                  ) : null}
                  <th scope="col">{c.cols.lot}</th>
                  <th scope="col">
                    <span className="f-visually-hidden">{c.images}</span>
                  </th>
                  <th scope="col">{c.cols.title}</th>
                  <th scope="col">{c.cols.category}</th>
                  <th scope="col">{c.cols.start}</th>
                  <th scope="col">{c.cols.estimate}</th>
                  <th scope="col">{c.cols.reserve}</th>
                  <th scope="col">{c.cols.status}</th>
                  {canEdit ? (
                    <th scope="col">
                      <span className="f-visually-hidden">{t.ws.edit}</span>
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {visible.map((lot) => (
                  <tr key={lot.id} aria-selected={selected.has(lot.id)}>
                    {canEdit ? (
                      <td>
                        <input type="checkbox" aria-label={c.selectLot(lot.lotNumber)} checked={selected.has(lot.id)} onChange={() => toggle(lot.id)} />
                      </td>
                    ) : null}
                    <td style={{ minInlineSize: 76 }}>
                      {canEdit && lot.publicationStatus === "DRAFT" ? (
                        <input
                          key={`${lot.id}-${lot.updatedAt}-n`}
                          className="f-input f-input--ltr"
                          aria-label={c.lotNumber}
                          defaultValue={lot.lotNumber}
                          maxLength={8}
                          onBlur={(e) => {
                            const v = e.target.value.trim().toUpperCase();
                            if (v && v !== lot.lotNumber) void inlinePatch(lot, { lotNumber: v });
                          }}
                        />
                      ) : (
                        <bdi>{lot.lotNumber}</bdi>
                      )}
                    </td>
                    <td>
                      <div className="f-thumbcell">
                        {/* eslint-disable-next-line @next/next/no-img-element -- pre-sized thumbnail derivative served by our storage/CDN */}
                        {lot.images[0] ? <img src={lot.images[0].thumbnailUrl ?? lot.images[0].url} alt="" loading="lazy" /> : null}
                      </div>
                    </td>
                    <td>
                      <button type="button" className="f-textbtn" style={{ whiteSpace: "normal", textAlign: "start" }} onClick={() => setEditing(lot)}>
                        {lot.title}
                      </button>
                    </td>
                    <td>{lot.category ? lot.category.name[locale] : "—"}</td>
                    <td style={{ minInlineSize: 110 }}>
                      {canEdit ? (
                        <input
                          key={`${lot.id}-${lot.updatedAt}-p`}
                          className="f-input f-input--ltr"
                          aria-label={`${c.startingPrice} ${lot.lotNumber}`}
                          inputMode="decimal"
                          defaultValue={minorToInput(lot.startingPrice.amountMinor)}
                          onBlur={(e) => {
                            const minor = parseDecimalToMinor(e.target.value, 2);
                            if (minor === null) {
                              setMessage({ tone: "error", text: t.codes.generic });
                              e.target.value = minorToInput(lot.startingPrice.amountMinor);
                            } else if (minor !== lot.startingPrice.amountMinor) void inlinePatch(lot, { startingPriceMinor: minor });
                          }}
                        />
                      ) : (
                        <bdi>{formatMoney(lot.startingPrice, locale)}</bdi>
                      )}
                    </td>
                    <td className="f-table__num">
                      <bdi>{formatEstimate(lot.estimateLow, lot.estimateHigh, locale) ?? "—"}</bdi>
                    </td>
                    <td className="f-table__num">
                      <bdi>{lot.reservePrice ? formatMoney(lot.reservePrice, locale) : "—"}</bdi>
                    </td>
                    <td>
                      <div className="f-inline">
                        <Badge tone={lot.publicationStatus === "PUBLISHED" ? "positive" : "neutral"}>{lot.publicationStatus === "PUBLISHED" ? t.pubStatus.PUBLISHED : t.pubStatus.DRAFT}</Badge>
                        {lot.status === "WITHDRAWN" ? <Badge tone="negative">{c.withdrawn}</Badge> : null}
                      </div>
                    </td>
                    {canEdit ? (
                      <td>
                        <div className="f-inline" style={{ flexWrap: "nowrap" }}>
                          <button type="button" className="f-iconbtn" aria-label={`${c.moveUp} ${lot.lotNumber}`} onClick={() => void move(lot, -1)}>
                            <Icon name="up" size={16} />
                          </button>
                          <button type="button" className="f-iconbtn" aria-label={`${c.moveDown} ${lot.lotNumber}`} onClick={() => void move(lot, 1)}>
                            <Icon name="down" size={16} />
                          </button>
                          <button
                            type="button"
                            className="f-iconbtn"
                            aria-label={`${c.duplicate} ${lot.lotNumber}`}
                            onClick={() => void api.post(`${base}/${lot.id}/duplicate`, {}).then(load).catch(fail)}
                          >
                            <Icon name="copy" size={16} />
                          </button>
                        </div>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <ul className="f-lots">
          {visible.map((lot) => (
            <li key={lot.id}>
              <article className="f-lotcard">
                <Art image={lot.images[0] ?? null} emptyLabel={t.common.noImage} alt="" />
                <div className="f-lotcard__meta">
                  <div className="f-lotcard__kicker">
                    <span>{t.common.lot(lot.lotNumber)}</span>
                    <span>{lot.publicationStatus === "PUBLISHED" ? t.pubStatus.PUBLISHED : t.pubStatus.DRAFT}</span>
                  </div>
                  <h3 className="f-lotcard__title">
                    <button type="button" className="f-textbtn" style={{ color: "inherit", whiteSpace: "normal", textAlign: "start" }} onClick={() => setEditing(lot)}>
                      {lot.title}
                    </button>
                  </h3>
                  <strong className="f-price__amount">
                    <bdi>{formatMoney(lot.startingPrice, locale)}</bdi>
                  </strong>
                </div>
              </article>
            </li>
          ))}
        </ul>
      )}

      {editing ? (
        <LotEditor
          locale={locale}
          houseSlug={houseSlug}
          base={base}
          currency={currency}
          lot={editing === "new" ? null : editing}
          categories={categories}
          canEdit={canEdit}
          onClose={() => setEditing(null)}
          onSaved={async (lot) => {
            setMessage({ tone: "success", text: c.lotSaved });
            await load();
            setEditing(lot ?? null);
          }}
        />
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Lot editor dialog                                                   */
/* ------------------------------------------------------------------ */

function LotEditor({
  locale,
  houseSlug,
  base,
  currency,
  lot,
  categories,
  canEdit,
  onClose,
  onSaved,
}: {
  locale: Locale;
  houseSlug: string;
  base: string;
  currency: string;
  lot: ManageLotDto | null;
  categories: CategoryDto[];
  canEdit: boolean;
  onClose: () => void;
  onSaved: (lot: ManageLotDto | null) => Promise<void>;
}) {
  const t = getDictionary(locale);
  const c = t.catalog;
  const S = t.mg.autosave;
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [library, setLibrary] = useState<MediaAssetDto[]>([]);
  const [current, setCurrent] = useState(lot);
  const published = current?.publicationStatus === "PUBLISHED";
  // Phase 04.7: autosave of existing lots (debounced), with an explicit save state and conflict
  // handling: the API refuses a write based on an outdated version (STALE_WRITE), so two staff
  // members never silently overwrite each other.
  const [saveState, setSaveState] = useState<"idle" | "dirty" | "saving" | "saved" | "error" | "conflict">("idle");
  const [formKey, setFormKey] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  const timer = useRef<number | null>(null);
  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
  }, []);

  useEffect(() => {
    if (!current) return;
    api.get<PageDto<MediaAssetDto>>(`${apiPath.house(houseSlug)}/media?status=READY&unattached=true&pageSize=60`).then((r) => setLibrary(r.items)).catch(() => undefined);
  }, [current, houseSlug]);

  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  const close = () => {
    if (dirty && !window.confirm(t.ws.leaveWarning)) return;
    onClose();
  };

  const money = (v: FormDataEntryValue | null, required: boolean): string | null | undefined => {
    const text = String(v ?? "").trim();
    if (!text) return required ? undefined : null;
    return parseDecimalToMinor(text, 2) ?? undefined;
  };

  const save = async (form: HTMLFormElement, auto: boolean) => {
    if (timer.current) window.clearTimeout(timer.current);
    if (auto && (!form.checkValidity() || saveState === "conflict")) return;
    const fd = new FormData(form);
    const text = (k: string) => String(fd.get(k) ?? "").trim();
    const startingPriceMinor = money(fd.get("start"), true);
    const estimateLowMinor = money(fd.get("low"), false);
    const estimateHighMinor = money(fd.get("high"), false);
    const reservePriceMinor = money(fd.get("reserve"), false);
    if (!startingPriceMinor || estimateLowMinor === undefined || estimateHighMinor === undefined || reservePriceMinor === undefined) {
      if (!auto) setError(t.codes.generic);
      return;
    }
    const body: Record<string, unknown> = {
      lotNumber: text("lotNumber"),
      title: text("title"),
      subtitle: text("subtitle") || null,
      description: text("description") || null,
      conditionReport: text("condition") || null,
      provenance: text("provenance") || null,
      tags: text("tags")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      categorySlug: text("category") || null,
      startingPriceMinor,
      estimateLowMinor,
      estimateHighMinor,
      reservePriceMinor,
      internalNotes: text("internalNotes") || null,
      externalRef: text("externalRef") || null,
    };
    if (current && published) delete body.lotNumber;
    setBusy(true);
    setError(null);
    setSaveState("saving");
    try {
      const saved = current ? await api.patch<ManageLotDto>(`${base}/${current.id}`, { ...body, expectedUpdatedAt: current.updatedAt }) : await api.post<ManageLotDto>(base, body);
      setDirty(false);
      setCurrent(saved);
      setSaveState("saved");
      await onSaved(saved);
    } catch (err) {
      if (err instanceof ClientApiError && err.code === "STALE_WRITE") {
        setSaveState("conflict");
      } else {
        setSaveState("error");
        setError(errorMessage(err, t.codes));
      }
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void save(e.currentTarget, false);
  };

  const changed = () => {
    setDirty(true);
    if (saveState !== "conflict") setSaveState("dirty");
    // New lots are created explicitly; existing lots save themselves after a short pause.
    if (!current || !canEdit) return;
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (formRef.current) void save(formRef.current, true);
    }, 2500);
  };

  const reloadLatest = async () => {
    if (!current) return;
    try {
      const fresh = await api.get<ManageLotDto>(`${base}/${current.id}`);
      setCurrent(fresh);
      setDirty(false);
      setSaveState("idle");
      setFormKey((k) => k + 1);
    } catch (err) {
      setError(errorMessage(err, t.codes));
    }
  };

  const imageAction = async (fn: () => Promise<ManageLotDto>) => {
    try {
      const saved = await fn();
      setCurrent(saved);
      await onSaved(saved);
    } catch (err) {
      setError(errorMessage(err, t.codes));
    }
  };

  const remove = async () => {
    if (!current || !window.confirm(c.deleteLotConfirm)) return;
    try {
      await api.del(`${base}/${current.id}`);
      setDirty(false);
      await onSaved(null);
      onClose();
    } catch (err) {
      setError(errorMessage(err, t.codes));
    }
  };

  return (
    <Dialog open onClose={close} title={current ? `${c.editLot} · ${current.lotNumber}` : c.newLot} closeLabel={t.lot.close} wide>
      <form key={formKey} ref={formRef} className="f-form" onSubmit={submit} onChange={changed} data-testid="lot-editor">
        {error ? <Notice tone="error">{error}</Notice> : null}
        {saveState === "conflict" ? (
          <Notice tone="warning">
            {S.conflict}{" "}
            <button type="button" className="f-textbtn" onClick={() => void reloadLatest()} data-testid="reload-latest">
              {S.reload}
            </button>
          </Notice>
        ) : null}
        {published ? <Notice tone="warning">{c.publishedLocked}</Notice> : null}
        <fieldset className="f-fieldset" disabled={!canEdit}>
          <legend>{t.auctionForm.basics}</legend>
          <div className="f-form-grid f-form-grid--3">
            <Field id="lot-number" label={c.lotNumber} required>
              <input id="lot-number" name="lotNumber" className="f-input f-input--ltr" required maxLength={8} pattern="[0-9]{1,6}[A-Za-z]{0,2}" defaultValue={current?.lotNumber} disabled={published} />
            </Field>
            <Field id="lot-title" label={c.lotTitle} required className="f-span-all">
              <input id="lot-title" name="title" className="f-input" required maxLength={250} defaultValue={current?.title} />
            </Field>
            <Field id="lot-subtitle" label={c.lotSubtitle} className="f-span-all">
              <input id="lot-subtitle" name="subtitle" className="f-input" maxLength={250} defaultValue={current?.subtitle ?? ""} />
            </Field>
            <Field id="lot-category" label={c.category}>
              <select id="lot-category" name="category" className="f-select-input" defaultValue={current?.category?.slug ?? ""}>
                <option value="">{c.noCategory}</option>
                {categories.map((cat) => (
                  <option key={cat.slug} value={cat.slug}>
                    {cat.name[locale]}
                  </option>
                ))}
              </select>
            </Field>
            <Field id="lot-tags" label={c.tags} className="f-span-all">
              <input id="lot-tags" name="tags" className="f-input" defaultValue={current?.tags.join(", ")} />
            </Field>
            <Field id="lot-description" label={c.lotDescription} className="f-span-all">
              <textarea id="lot-description" name="description" className="f-textarea" maxLength={20000} defaultValue={current?.description ?? ""} />
            </Field>
            <Field id="lot-condition" label={c.condition}>
              <textarea id="lot-condition" name="condition" className="f-textarea" maxLength={10000} defaultValue={current?.conditionReport ?? ""} />
            </Field>
            <Field id="lot-provenance" label={c.provenance}>
              <textarea id="lot-provenance" name="provenance" className="f-textarea" maxLength={10000} defaultValue={current?.provenance ?? ""} />
            </Field>
          </div>
        </fieldset>

        <fieldset className="f-fieldset" disabled={!canEdit}>
          <legend>
            {t.auctionForm.money} · <bdi>{currency}</bdi>
          </legend>
          <div className="f-form-grid f-form-grid--3">
            <Field id="lot-start" label={c.startingPrice} required>
              <input id="lot-start" name="start" className="f-input f-input--ltr" inputMode="decimal" required defaultValue={minorToInput(current?.startingPrice.amountMinor)} />
            </Field>
            <Field id="lot-low" label={c.estimateLow}>
              <input id="lot-low" name="low" className="f-input f-input--ltr" inputMode="decimal" defaultValue={minorToInput(current?.estimateLow?.amountMinor)} />
            </Field>
            <Field id="lot-high" label={c.estimateHigh}>
              <input id="lot-high" name="high" className="f-input f-input--ltr" inputMode="decimal" defaultValue={minorToInput(current?.estimateHigh?.amountMinor)} />
            </Field>
            <Field id="lot-reserve" label={c.reserve} hint={c.reserveHint}>
              <input id="lot-reserve" name="reserve" className="f-input f-input--ltr" inputMode="decimal" defaultValue={minorToInput(current?.reservePrice?.amountMinor)} />
            </Field>
            <Field id="lot-ref" label={c.externalRef}>
              <input id="lot-ref" name="externalRef" className="f-input f-input--ltr" maxLength={100} defaultValue={current?.externalRef ?? ""} />
            </Field>
            <Field id="lot-notes" label={c.internalNotes} className="f-span-all">
              <textarea id="lot-notes" name="internalNotes" className="f-textarea" maxLength={10000} defaultValue={current?.internalNotes ?? ""} />
            </Field>
          </div>
        </fieldset>

        {current ? (
          <fieldset className="f-fieldset" disabled={!canEdit}>
            <legend>{c.images}</legend>
            <ul className="f-media-grid">
              {current.images.map((img, i) => (
                <li key={img.id} className="f-media-card">
                  <Art image={{ ...img, url: img.thumbnailUrl ?? img.url }} emptyLabel="" alt="" />
                  <div className="f-media-card__body">
                    {i === 0 ? <Badge tone="brand">{c.primary}</Badge> : (
                      <button type="button" className="f-textbtn" onClick={() => void imageAction(() => api.put<ManageLotDto>(`${base}/${current.id}/images/order`, { ids: [img.id, ...current.images.filter((x) => x.id !== img.id).map((x) => x.id)] }))}>
                        {c.makePrimary}
                      </button>
                    )}
                    <button type="button" className="f-textbtn" onClick={() => void imageAction(() => api.del<ManageLotDto>(`${base}/${current.id}/images/${img.id}`))}>
                      {c.removeImage}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
            {library.length ? (
              <div className="f-inline" style={{ marginBlockStart: 12 }}>
                <label htmlFor="add-image" className="f-meta">
                  {c.addImages}
                </label>
                <select
                  id="add-image"
                  className="f-select-input"
                  style={{ inlineSize: "auto" }}
                  value=""
                  onChange={(e) => {
                    const assetId = e.target.value;
                    if (assetId) void imageAction(() => api.post<ManageLotDto>(`${base}/${current.id}/images`, { assetId }));
                  }}
                >
                  <option value="">—</option>
                  {library.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.originalFilename}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </fieldset>
        ) : null}

        {canEdit ? (
          <div className="f-form-actions">
            <Button type="submit" disabled={busy} data-testid="save-lot">
              {busy ? t.ws.saving : c.saveLot}
            </Button>
            <Button type="button" variant="outline" onClick={close}>
              {t.ws.cancel}
            </Button>
            {current && !published ? (
              <Button type="button" variant="outline" onClick={() => void remove()}>
                <Icon name="trash" size={16} /> {c.deleteLot}
              </Button>
            ) : null}
            <span className="m-savestate" role="status" data-state={saveState} data-testid="save-state">
              {saveState === "saving" ? S.saving : saveState === "saved" ? S.saved : saveState === "dirty" || dirty ? (current ? S.pending : t.ws.unsaved) : saveState === "conflict" ? S.conflictShort : saveState === "error" ? S.failed : current ? S.auto : null}
            </span>
          </div>
        ) : null}
      </form>
    </Dialog>
  );
}
