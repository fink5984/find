"use client";

/**
 * Bidding administration (Phase 04.5): increment schedules (immutable, versioned by copying),
 * auction bidding rules (new rule versions; locked fields refused by the engine) and engine
 * controls for non-live auctions. All validation and locking is enforced by the API/engine.
 */
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { BiddingRulesDto, IncrementBandDto, IncrementScheduleDto, ManageAuctionEngineDto, SettingEntryDto } from "@find/contracts";
import { Amount, Badge, Button, Field, Notice, Panel } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { formatMoney } from "@/i18n/format";
import { newCommandKey } from "@/lib/bidding-sync";
import { api, ClientApiError } from "@/lib/client-api";
import { bandIssues, previewLadder } from "@/lib/increments";
import { apiPath, ws } from "@/lib/routes";

type T = ReturnType<typeof getDictionary>;
const errText = (t: T, e: unknown) => (e instanceof ClientApiError ? (t.codes[e.code] ?? e.code) : t.codes.generic);

/* ======================================================================================== */
/* Increment schedules                                                                       */
/* ======================================================================================== */

export function ScheduleEditor({ locale, houseSlug, canEdit, canSetDefault }: { locale: Locale; houseSlug: string; canEdit: boolean; canSetDefault: boolean }) {
  const t = getDictionary(locale);
  const S = t.adm.schedules;
  const base = apiPath.house(houseSlug);
  const [list, setList] = useState<IncrementScheduleDto[]>([]);
  const [def, setDef] = useState<SettingEntryDto | null>(null);
  const [name, setName] = useState("");
  const [bands, setBands] = useState<IncrementBandDto[]>([
    { fromMinor: "0", toMinor: "50000", incrementMinor: "2500" },
    { fromMinor: "50000", toMinor: null, incrementMinor: "5000" },
  ]);
  const [start, setStart] = useState("10000");
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    setList(await api.get<IncrementScheduleDto[]>(`${base}/increment-schedules`));
    const cfg = await api.get<SettingEntryDto[]>(`${base}/config`).catch(() => []);
    setDef(cfg.find((e) => e.key === "bidding.defaultScheduleId") ?? null);
  }, [base]);
  useEffect(() => {
    // Deferred to a callback: state is only set when the request settles (no synchronous setState in the effect).
    const id = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(id);
  }, [load]);

  const issues = bandIssues(bands);
  const setBand = (i: number, patch: Partial<IncrementBandDto>) =>
    setBands((cur) => {
      const next = cur.map((b, n) => (n === i ? { ...b, ...patch } : b));
      // Keep the next band contiguous with this band's upper bound.
      if (patch.toMinor !== undefined && next[i + 1] && patch.toMinor !== null) next[i + 1] = { ...next[i + 1]!, fromMinor: patch.toMinor };
      return next;
    });

  const create = async () => {
    setMsg(null);
    try {
      await api.post(`${base}/increment-schedules`, { name, bands });
      setMsg({ tone: "success", text: t.adm.saved });
      setName("");
      await load();
    } catch (e) {
      setMsg({ tone: "error", text: errText(t, e) });
    }
  };

  const makeDefault = async (id: string) => {
    if (!def) return;
    try {
      await api.put(`${base}/config`, { changes: [{ key: "bidding.defaultScheduleId", value: id, expectedVersion: def.version }] });
      await load();
    } catch (e) {
      setMsg({ tone: "error", text: errText(t, e) });
    }
  };

  return (
    <Panel title={S.title} id="schedules">
      <p className="f-meta">{S.lead}</p>
      {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}
      <ul className="f-list" data-testid="schedules">
        {list.map((s) => (
          <li key={s.id}>
            <span>
              <strong>{s.name}</strong>{" "}
              <bdi className="f-meta">{s.bands.map((b) => `${b.fromMinor}–${b.toMinor ?? "∞"}:+${b.incrementMinor}`).join(" · ")}</bdi> {def?.value === s.id ? <Badge tone="positive">{S.default}</Badge> : null}
            </span>
            <span className="f-inline">
              {canEdit ? (
                <Button size="sm" variant="soft" onClick={() => (setBands(s.bands.map((b) => ({ ...b }))), setName(`${s.name} (2)`))}>
                  {S.copy}
                </Button>
              ) : null}
              {canSetDefault && def?.editable && def.value !== s.id ? (
                <Button size="sm" variant="outline" onClick={() => void makeDefault(s.id)}>
                  {S.setDefault}
                </Button>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      {canEdit ? (
        <div className="f-stack" data-testid="schedule-editor">
          <Field id="schedule-name" label={S.name} required>
            <input id="schedule-name" className="f-input" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <div className="f-tablewrap">
            <table className="f-table">
              <thead>
                <tr>
                  <th scope="col">{S.from}</th>
                  <th scope="col">{S.to}</th>
                  <th scope="col">{S.increment}</th>
                  <th scope="col">
                    <span className="f-visually-hidden">{S.removeBand}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {bands.map((b, i) => (
                  <tr key={i}>
                    <td>
                      <input aria-label={`${S.from} ${i + 1}`} className="f-input f-input--ltr" value={b.fromMinor} onChange={(e) => setBand(i, { fromMinor: e.target.value.replace(/[^0-9]/g, "") })} />
                    </td>
                    <td>
                      <input aria-label={`${S.to} ${i + 1}`} className="f-input f-input--ltr" value={b.toMinor ?? ""} onChange={(e) => setBand(i, { toMinor: e.target.value === "" ? null : e.target.value.replace(/[^0-9]/g, "") })} />
                    </td>
                    <td>
                      <input aria-label={`${S.increment} ${i + 1}`} className="f-input f-input--ltr" value={b.incrementMinor} onChange={(e) => setBand(i, { incrementMinor: e.target.value.replace(/[^0-9]/g, "") })} />
                    </td>
                    <td>
                      <Button size="sm" variant="soft" disabled={bands.length <= 1} onClick={() => setBands((cur) => cur.filter((_, n) => n !== i))}>
                        {S.removeBand}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="f-inline">
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                setBands((cur) => {
                  const last = cur[cur.length - 1]!;
                  const from = last.toMinor ?? (BigInt(last.fromMinor || "0") + 100000n).toString();
                  return [...cur.slice(0, -1), { ...last, toMinor: from }, { fromMinor: from, toMinor: null, incrementMinor: last.incrementMinor }];
                })
              }
            >
              {S.addBand}
            </Button>
          </div>
          {issues.length ? (
            <Notice tone="warning">
              {S.invalid}: <bdi>{issues.join(", ")}</bdi>
            </Notice>
          ) : null}
          <div className="f-inline">
            <label htmlFor="ladder-start">{S.preview}</label>
            <input id="ladder-start" className="f-input f-input--ltr" style={{ maxInlineSize: 140 }} value={start} onChange={(e) => setStart(e.target.value.replace(/[^0-9]/g, ""))} />
            <bdi data-testid="ladder-preview">{previewLadder(bands, start).join(" → ")}</bdi>
          </div>
          <Button disabled={!name.trim() || issues.length > 0} onClick={() => void create()} data-testid="schedule-create">
            {S.create}
          </Button>
        </div>
      ) : null}
    </Panel>
  );
}

/* ======================================================================================== */
/* Auction bidding rules                                                                     */
/* ======================================================================================== */

const ENUMS: Record<string, readonly string[]> = {
  offIncrementPolicy: ["REJECT", "ACCEPT"],
  advanceResolution: ["IMMEDIATE", "AT_OPEN"],
  reserveVisibility: ["HIDDEN", "SHOW_MET"],
  proxyReductionPolicy: ["DISALLOW", "ALLOW_ABOVE_PRICE"],
  proxyCancellationPolicy: ["DISALLOW", "WHEN_NOT_LEADING"],
  aggregateLimitPolicy: ["NONE", "MAX_COMMITMENT"],
  reopenPolicy: ["DISALLOW", "UNSOLD_ONLY"],
  auctioneerOverridePolicy: ["NONE", "RESERVE_OVERRIDE_WITH_AUTHORIZATION"],
};

export function RulesEditor({ locale, houseSlug, auctionSlug, canEdit }: { locale: Locale; houseSlug: string; auctionSlug: string; canEdit: boolean }) {
  const t = getDictionary(locale);
  const R = t.adm.rules;
  const base = apiPath.auction(houseSlug, auctionSlug);
  const [rules, setRules] = useState<BiddingRulesDto | null | undefined>(undefined);
  const [schedules, setSchedules] = useState<IncrementScheduleDto[]>([]);
  const [engine, setEngine] = useState<ManageAuctionEngineDto | null>(null);
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    const [r, s, e] = await Promise.all([api.get<BiddingRulesDto | null>(`${base}/bidding-rules`), api.get<IncrementScheduleDto[]>(`${apiPath.house(houseSlug)}/increment-schedules`), api.get<ManageAuctionEngineDto>(`${base}/engine`).catch(() => null)]);
    setRules(r);
    setSchedules(s);
    setEngine(e);
    setDraft({});
  }, [base, houseSlug]);
  useEffect(() => {
    // Deferred to a callback: state is only set when the request settles (no synchronous setState in the effect).
    const id = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(id);
  }, [load]);

  if (rules === undefined) return <Notice tone="info">…</Notice>;
  if (rules === null) return <Notice tone="info">{R.noRules}</Notice>;
  const started = Boolean(engine?.lots.some((l) => l.bidCount > 0));
  const val = (k: keyof BiddingRulesDto | string) => (k in draft ? draft[k] : (rules as unknown as Record<string, unknown>)[k]);
  const set = (k: string, v: unknown) => setDraft((d) => ({ ...d, [k]: v }));
  const boolField = (k: "directBids" | "maxBids" | "absenteeBids" | "jumpBidsAllowed" | "approvalRequired", label: string) => (
    <label key={k} className="f-checkbox">
      <input type="checkbox" disabled={!canEdit} checked={Boolean(val(k))} onChange={(e) => set(k, e.target.checked)} /> {label}
    </label>
  );

  const save = async () => {
    setMsg(null);
    const body: Record<string, unknown> = { ...draft };
    if ("maxBid" in body) delete body.maxBid;
    if (reason.trim()) body.reason = reason.trim();
    try {
      await api.put(`${base}/bidding-rules`, body);
      setMsg({ tone: "success", text: t.adm.saved });
      setReason("");
      await load();
    } catch (e) {
      setMsg({ tone: "error", text: errText(t, e) });
    }
  };

  return (
    <Panel title={`${R.title} · ${R.version} ${rules.version}`} action={<Badge tone={started ? "negative" : "positive"}>{started ? R.locked : R.unlocked}</Badge>}>
      {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}
      <div className="f-form-grid" data-testid="rules-editor">
        <Field id="rules-schedule" label={R.schedule}>
          <select id="rules-schedule" className="f-select-input" disabled={!canEdit} value={String(val("incrementScheduleId"))} onChange={(e) => set("incrementScheduleId", e.target.value)}>
            {schedules.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
            {!schedules.some((s) => s.id === rules.incrementScheduleId) ? <option value={rules.incrementScheduleId}>{rules.incrementScheduleId.slice(0, 8)}</option> : null}
          </select>
        </Field>
        {boolField("directBids", R.fields.directBidsEnabled!)}
        {boolField("maxBids", R.fields.proxyBidsEnabled!)}
        {boolField("absenteeBids", R.fields.absenteeBidsEnabled!)}
        {boolField("jumpBidsAllowed", R.fields.jumpBidsAllowed!)}
        {boolField("approvalRequired", R.fields.approvalRequired!)}
        {Object.entries(ENUMS).map(([k, values]) => (
          <Field key={k} id={`rules-${k}`} label={R.fields[k] ?? k}>
            <select id={`rules-${k}`} className="f-select-input" disabled={!canEdit} value={String(val(k))} onChange={(e) => set(k, e.target.value)}>
              {values.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </Field>
        ))}
        <Field id="rules-cutoff" label={R.fields.preBidCutoffAt!}>
          <input id="rules-cutoff" type="datetime-local" className="f-input" disabled={!canEdit} onChange={(e) => set("preBidCutoffAt", e.target.value ? new Date(e.target.value).toISOString() : null)} />
        </Field>
        <Field id="rules-maxbid" label={R.fields.maxBidMinor!}>
          <input id="rules-maxbid" className="f-input f-input--ltr" disabled={!canEdit} defaultValue={rules.maxBid?.amountMinor ?? ""} onChange={(e) => set("maxBidMinor", e.target.value.replace(/[^0-9]/g, "") || null)} />
        </Field>
        <Field id="rules-perlot" label={R.fields.defaultPerLotLimitMinor!}>
          <input id="rules-perlot" className="f-input f-input--ltr" disabled={!canEdit} defaultValue={rules.defaultPerLotLimit?.amountMinor ?? ""} onChange={(e) => set("defaultPerLotLimitMinor", e.target.value.replace(/[^0-9]/g, "") || null)} />
        </Field>
      </div>
      {canEdit ? (
        <div className="f-inline">
          <label className="f-visually-hidden" htmlFor="rules-reason">
            {t.adm.reason}
          </label>
          <input id="rules-reason" className="f-input" placeholder={t.adm.reason} value={reason} onChange={(e) => setReason(e.target.value)} />
          <Button disabled={!Object.keys(draft).length} onClick={() => void save()} data-testid="rules-save">
            {R.save}
          </Button>
        </div>
      ) : null}
    </Panel>
  );
}

/* ======================================================================================== */
/* Engine controls (non-live auctions; live auctions use the studio)                         */
/* ======================================================================================== */

export function EngineControls({ locale, houseSlug, auctionSlug, format, canOperate, canCorrect }: { locale: Locale; houseSlug: string; auctionSlug: string; format: "LIVE" | "TIMED"; canOperate: boolean; canCorrect: boolean }) {
  const t = getDictionary(locale);
  const E = t.adm.engine;
  const base = apiPath.auction(houseSlug, auctionSlug);
  const [d, setD] = useState<ManageAuctionEngineDto | null>(null);
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [seq, setSeq] = useState("");
  const [reason, setReason] = useState("");
  const load = useCallback(async () => setD(await api.get<ManageAuctionEngineDto>(`${base}/engine`)), [base]);
  useEffect(() => {
    const id = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(id);
  }, [load]);
  const run = async (path: string, body: Record<string, unknown>) => {
    setMsg(null);
    try {
      await api.post(`${base}${path}`, { ...body, idempotencyKey: newCommandKey() });
      setMsg({ tone: "success", text: t.adm.saved });
    } catch (e) {
      setMsg({ tone: "error", text: errText(t, e) });
    }
    await load();
  };
  if (!d) return <Notice tone="info">…</Notice>;
  const auctionCommands = ["ENABLE_PRE_BIDDING", "START", "PAUSE", "RESUME", "COMPLETE", ...(canCorrect ? ["CANCEL"] : [])];
  return (
    <Panel title={E.title}>
      <p className="f-meta">{E.lead}</p>
      {format === "LIVE" ? (
        <Notice tone="info">
          {E.useStudio} <Link href={ws.live(locale, houseSlug, auctionSlug)}>{t.live.studio}</Link>
        </Notice>
      ) : null}
      {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}
      <p>
        <Badge tone={d.runState === "OPEN" ? "live" : "neutral"}>{t.runState[d.runState] ?? d.runState}</Badge>
      </p>
      {canOperate && format === "TIMED" ? (
        <div className="f-inline" data-testid="engine-auction-commands">
          {auctionCommands.map((c) => (
            <Button key={c} size="sm" variant={c === "CANCEL" ? "soft" : "outline"} onClick={() => (c === "CANCEL" || c === "COMPLETE" ? window.confirm(E.commands[c]) : true) && void run("/engine/commands", { command: c })}>
              {E.commands[c]}
            </Button>
          ))}
        </div>
      ) : null}
      <h3>{E.lots}</h3>
      <div className="f-tablewrap">
        <table className="f-table" data-testid="engine-lots">
          <tbody>
            {d.lots.map((l) => (
              <tr key={l.lotNumber}>
                <td>
                  <bdi>{l.lotNumber}</bdi> · {l.title}
                </td>
                <td>{t.live.lotStatus[l.status]}</td>
                <td className="f-table__num">{l.currentPrice ? <Amount>{formatMoney(l.currentPrice, locale)}</Amount> : "—"}</td>
                <td>{l.leader?.name ?? ""}</td>
                <td>
                  {canOperate && format === "TIMED" ? (
                    <span className="f-inline">
                      {(["OPEN", "CLOSE", "PASS", "WITHDRAW"] as const).map((c) => (
                        <Button key={c} size="sm" variant="soft" onClick={() => void run(`/lots/${encodeURIComponent(l.lotNumber)}/engine/commands`, { command: c })}>
                          {E.lotCommands[c]}
                        </Button>
                      ))}
                    </span>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>{E.awards}</h3>
      <ul className="f-list">
        {d.awards.map((a) => (
          <li key={a.lotNumber}>
            <span>
              <bdi>{a.lotNumber}</bdi> · {a.winner.name} · {a.status}
            </span>
            <Amount>{formatMoney(a.hammerPrice, locale)}</Amount>
          </li>
        ))}
      </ul>
      {canCorrect ? (
        <div className="f-stack">
          <h3>{E.correction}</h3>
          <div className="f-inline">
            <label className="f-visually-hidden" htmlFor="corr-lot">
              {t.live.lot}
            </label>
            <select id="corr-lot" className="f-select-input" onChange={(e) => setSeq((s) => s.split("|")[1] ? `${e.target.value}|${s.split("|")[1]}` : `${e.target.value}|`)}>
              <option value="">{t.live.lot}</option>
              {d.lots.map((l) => (
                <option key={l.lotNumber} value={l.lotNumber}>
                  {l.lotNumber}
                </option>
              ))}
            </select>
            <label className="f-visually-hidden" htmlFor="corr-seq">
              {E.bidSequence}
            </label>
            <input id="corr-seq" className="f-input f-input--ltr" style={{ maxInlineSize: 100 }} placeholder={E.bidSequence} onChange={(e) => setSeq((s) => `${s.split("|")[0] ?? ""}|${e.target.value}`)} />
            <label className="f-visually-hidden" htmlFor="corr-reason">
              {t.adm.reason}
            </label>
            <input id="corr-reason" className="f-input" placeholder={t.adm.reason} value={reason} onChange={(e) => setReason(e.target.value)} />
            <Button size="sm" variant="outline" disabled={!seq.split("|")[0] || reason.trim().length < 5} onClick={() => void run(`/lots/${encodeURIComponent(seq.split("|")[0]!)}/corrections`, { type: seq.split("|")[1] ? "VOID_BID" : "VOID_AWARD", bidSequence: seq.split("|")[1] ? Number(seq.split("|")[1]) : undefined, reason })}>
              {seq.split("|")[1] ? E.voidBid : E.voidAward}
            </Button>
          </div>
        </div>
      ) : null}
    </Panel>
  );
}
