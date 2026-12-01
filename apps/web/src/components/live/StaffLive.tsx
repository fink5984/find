"use client";

/**
 * Clerk Control Studio and Auctioneer View (package 04).
 *
 * Every button issues ONE server command (live studio → Phase 03 engine). Success is shown only
 * from the committed server response; a lost response keeps the same idempotency key for the
 * retry (never a second command). SELL / PASS / WITHDRAW / END / REOPEN always ask for confirmation
 * and carry the lot state version the operator saw. Shortcuts never fire while typing.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { minorToDecimalString, parseDecimalToMinor, type LiveCommand, type LiveRoomDto, type StaffLiveSessionDto } from "@find/contracts";
import { Amount, Badge, Button, Dialog, Field, Notice, Panel, Stat } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { formatMoney } from "@/i18n/format";
import { newCommandKey } from "@/lib/bidding-sync";
import { apiPath } from "@/lib/routes";
import { PriceBlock, statusTone } from "./BuyerLiveRoom";
import { useStaffLive } from "./useLive";

type T = ReturnType<typeof getDictionary>;

const SHORTCUT_DEFAULTS: Record<string, string> = { floorBid: "b", focusPaddle: "p", goingOnce: "1", goingTwice: "2", sell: "s", pass: "x", openNext: "n", pause: "z", search: "/" };

const SHORTCUTS_KEY = "find:live-shortcuts";
const subscribeShortcuts = (cb: () => void) => {
  window.addEventListener("storage", cb);
  return () => window.removeEventListener("storage", cb);
};
const readShortcuts = (): string | null => window.localStorage.getItem(SHORTCUTS_KEY);
function parseShortcuts(raw: string | null): Record<string, string> {
  if (!raw) return SHORTCUT_DEFAULTS;
  try {
    return { ...SHORTCUT_DEFAULTS, ...(JSON.parse(raw) as Record<string, string>) };
  } catch {
    return SHORTCUT_DEFAULTS;
  }
}

function useShortcuts(): [Record<string, string>, (k: Record<string, string>) => void] {
  // Saved shortcuts: read from local storage on the client (server snapshot: the defaults).
  const stored = useSyncExternalStore(subscribeShortcuts, readShortcuts, () => null);
  const [edited, setMap] = useState<typeof SHORTCUT_DEFAULTS | null>(null);
  const map = useMemo(() => edited ?? parseShortcuts(stored), [edited, stored]);
  const save = (next: Record<string, string>) => {
    setMap(next);
    window.localStorage.setItem("find:live-shortcuts", JSON.stringify(next));
  };
  return [map, save];
}

/** One in-flight action at a time; the same key is reused if the response was lost. */
function useCommands(base: string, clientId: string, reload: () => Promise<void>, t: T) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const pending = useRef<{ sig: string; key: string } | null>(null);

  const post = useCallback(
    async (path: string, body: Record<string, unknown>, okText?: string): Promise<boolean> => {
      const sig = `${path}:${JSON.stringify(body)}`;
      const key = pending.current?.sig === sig ? pending.current.key : newCommandKey();
      pending.current = { sig, key };
      setBusy(true);
      try {
        const res = await fetch(`${base}${path}`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, idempotencyKey: key, clientId }) });
        pending.current = null;
        const data = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string; details?: { issue: string }[] } } | null;
        if (!res.ok) {
          const code = data?.error?.details?.[0]?.issue ?? data?.error?.message ?? data?.error?.code ?? "generic";
          setMessage({ tone: "error", text: t.codes[code] ?? t.codes[data?.error?.code ?? "generic"] ?? t.codes.generic });
          await reload();
          return false;
        }
        if (okText) setMessage({ tone: "success", text: okText });
        await reload();
        return true;
      } catch {
        // Network loss: keep the key so a retry replays the same command.
        setMessage({ tone: "error", text: t.codes.network ?? t.codes.generic });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [base, clientId, reload, t],
  );
  return { busy, message, setMessage, post };
}

function asRoom(d: StaffLiveSessionDto): LiveRoomDto {
  return { house: { slug: "", name: "", logoUrl: null }, auction: d.auction, status: d.status, sequence: d.sequence, stateVersion: d.stateVersion, currentLot: d.currentLot, progress: d.progress, upcoming: [], recent: [], broadcast: d.broadcast, publicBidSources: true, serverTime: d.serverTime };
}

function ControlBar({ d, t, base, clientId, reload }: { d: StaffLiveSessionDto; t: T; base: string; clientId: string; reload: () => Promise<void> }) {
  const [target, setTarget] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    setErr(null);
    const res = await fetch(`${base}/control`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, clientId, ...extra }) });
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: { message?: string; code?: string } } | null;
      setErr(t.codes[data?.error?.message ?? ""] ?? t.codes[data?.error?.code ?? "generic"] ?? t.codes.generic);
    }
    await reload();
  };
  const l = d.lease;
  const operators = d.staff.filter((s) => s.userId !== d.you.userId && s.role !== "OBSERVER");
  return (
    <div className="f-stack" data-testid="control-bar" data-held={l.heldByYou ? "yes" : "no"}>
      <Badge tone={l.heldByYou ? "positive" : l.holder ? "neutral" : "negative"}>{l.heldByYou ? t.live.controlYou : l.holder ? t.live.controlHeldBy(l.holder.name) : t.live.controlFree}</Badge>
      {d.you.canOperate ? (
        <div className="f-inline">
          {!l.heldByYou ? (
            <Button size="sm" onClick={() => void act("ACQUIRE")} data-testid="acquire-control" disabled={Boolean(l.holder) && l.holder?.userId !== d.you.userId}>
              {t.live.acquire}
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={() => void act("RELEASE")}>
              {t.live.release}
            </Button>
          )}
          {!l.heldByYou && l.holder && d.you.canSupervise ? (
            <Button size="sm" variant="outline" onClick={() => void act("TAKEOVER", { reason: "supervisor" })} data-testid="takeover-control">
              {t.live.takeover}
            </Button>
          ) : null}
          {l.heldByYou && operators.length ? (
            <>
              <label className="f-visually-hidden" htmlFor="transfer-to">
                {t.live.transferTo}
              </label>
              <select id="transfer-to" className="f-select-input" value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">{t.live.transferTo}</option>
                {operators.map((s) => (
                  <option key={`${s.userId}-${s.role}`} value={s.userId}>
                    {s.name} · {t.live.role[s.role]}
                  </option>
                ))}
              </select>
              <Button size="sm" variant="outline" disabled={!target} onClick={() => void act("TRANSFER", { toUserId: target })}>
                {t.live.transfer}
              </Button>
            </>
          ) : null}
        </div>
      ) : (
        <span>{t.live.readOnlyMode}</span>
      )}
      {err ? <Notice tone="error">{err}</Notice> : null}
    </div>
  );
}

function ConfirmDialog({ t, state, onClose, onConfirm, busy }: { t: T; state: { text: string; needReason: boolean } | null; onClose: () => void; onConfirm: (reason: string) => void; busy: boolean }) {
  const [reason, setReason] = useState("");
  // Reset the reason whenever another confirmation opens (adjusted during render).
  const [forState, setForState] = useState(state);
  if (forState !== state) {
    setForState(state);
    setReason("");
  }
  return (
    <Dialog open={Boolean(state)} onClose={onClose} title={t.live.confirmTitle} closeLabel={t.live.cancel}>
      <p data-testid="confirm-text">{state?.text}</p>
      {state?.needReason ? (
        <Field id="confirm-reason" label={t.live.reason}>
          <input id="confirm-reason" className="f-input" value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      ) : null}
      <div className="f-form-actions">
        <Button onClick={() => onConfirm(reason)} disabled={busy || (state?.needReason && reason.trim().length < 5)} data-testid="confirm-action">
          {t.live.confirm}
        </Button>
        <Button variant="outline" onClick={onClose}>
          {t.live.cancel}
        </Button>
      </div>
    </Dialog>
  );
}

function toMajor(minor: string | undefined | null, currency: string): string {
  if (!minor) return "";
  void currency;
  return minorToDecimalString(minor, 2);
}

export function ClerkStudio({ locale, houseSlug, auctionSlug, mode = "clerk" }: { locale: Locale; houseSlug: string; auctionSlug: string; mode?: "clerk" | "auctioneer" }) {
  const t = getDictionary(locale);
  const base = apiPath.live(houseSlug, auctionSlug);
  const { data: d, conn, reload, clientId } = useStaffLive(base);
  const { busy, message, setMessage, post } = useCommands(base, clientId, reload, t);
  const [confirm, setConfirm] = useState<{ text: string; needReason: boolean; run: (reason: string) => Promise<void> } | null>(null);
  const [paddle, setPaddle] = useState("");
  const [amount, setAmount] = useState("");
  const [phoneAmounts, setPhoneAmounts] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState("");
  const [shortcuts, saveShortcuts] = useShortcuts();
  const [help, setHelp] = useState(false);
  const paddleRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const cur = d?.currentLot ?? null;
  const next = d?.nextLot ?? null;
  const held = d?.lease.heldByYou ?? false;
  const currency = d?.auction.currency ?? "ILS";

  // Default floor amount = the engine's next minimum bid (the clerk may type a jump bid).
  const nextMin = cur?.bidding.nextMinimumBid?.amountMinor ?? null;
  // Reset to the new minimum whenever it changes (adjusted during render, not in an effect).
  const [amountFor, setAmountFor] = useState(`${nextMin}|${currency}`);
  if (amountFor !== `${nextMin}|${currency}`) {
    setAmountFor(`${nextMin}|${currency}`);
    setAmount(toMajor(nextMin, currency));
  }

  const command = useCallback(
    async (command: LiveCommand, extra: Record<string, unknown> = {}) => post("/commands", { command, ...extra }),
    [post],
  );

  const ask = useCallback(
    (command: LiveCommand, extra: Record<string, unknown> = {}) => {
      if (!d) return;
      const lot = (extra.lotNumber as string | undefined) ?? cur?.lotNumber ?? "";
      const price = cur?.bidding.currentPrice ? formatMoney(cur.bidding.currentPrice, locale) : "—";
      const text = command === "SELL" ? t.live.confirmSell(lot, price) : command === "PASS" ? t.live.confirmPass(lot) : command === "WITHDRAW" ? t.live.confirmWithdraw(lot) : command === "END" ? t.live.confirmEnd : t.live.confirmReopen(lot);
      const version = cur?.bidding.stateVersion;
      setConfirm({
        text,
        needReason: command === "REOPEN" || command === "WITHDRAW",
        run: async (reason) => {
          await post("/commands", { command, ...extra, ...(command === "SELL" || command === "PASS" ? { expectedStateVersion: version } : {}), ...(reason ? { reason } : {}) });
          setConfirm(null);
        },
      });
    },
    [d, cur, locale, t, post],
  );

  const floorBid = async (e?: FormEvent) => {
    e?.preventDefault();
    const minor = parseDecimalToMinor(amount, 2);
    if (!minor || !paddle) return;
    const ok = await post("/floor-bids", { paddleNumber: paddle, amountMinor: minor, currency, expectedStateVersion: cur?.bidding.stateVersion }, t.live.bidRecorded);
    if (ok) setPaddle("");
  };

  const phoneBid = async (id: string) => {
    const minor = parseDecimalToMinor(phoneAmounts[id] ?? toMajor(nextMin, currency), 2);
    if (!minor) return;
    await post("/phone-bids", { phoneAssignmentId: id, amountMinor: minor, currency, expectedStateVersion: cur?.bidding.stateVersion }, t.live.bidRecorded);
  };

  const queueAction = async (action: "SKIP" | "RESTORE" | "MOVE", lotNumber: string, toPosition?: number) => {
    setMessage(null);
    const res = await fetch(`${base}/queue`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, lotNumber, clientId, ...(toPosition ? { toPosition } : {}) }) });
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: { message?: string; code?: string } } | null;
      setMessage({ tone: "error", text: t.codes[data?.error?.message ?? ""] ?? t.codes[data?.error?.code ?? "generic"] ?? t.codes.generic });
    }
    await reload();
  };

  // Keyboard shortcuts (never while typing; final actions open the confirmation dialog).
  useEffect(() => {
    if (mode !== "clerk") return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey || confirm || !d || !held) return;
      const k = e.key.toLowerCase();
      const hit = Object.entries(shortcuts).find(([, key]) => key === k)?.[0];
      if (!hit) return;
      e.preventDefault();
      if (hit === "goingOnce") void command("GOING_ONCE");
      else if (hit === "goingTwice") void command("GOING_TWICE");
      else if (hit === "sell") ask("SELL");
      else if (hit === "pass") ask("PASS");
      else if (hit === "openNext" && next) void command("OPEN_LOT", { lotNumber: next.lotNumber });
      else if (hit === "pause") void command(d.status === "PAUSED" ? "RESUME" : "PAUSE");
      else if (hit === "focusPaddle" || hit === "floorBid") paddleRef.current?.focus();
      else if (hit === "search") searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, shortcuts, confirm, d, held, next, command, ask]);

  const queue = useMemo(() => (d?.queue ?? []).filter((q) => !filter || q.lotNumber.includes(filter.toUpperCase()) || q.title.toLowerCase().includes(filter.toLowerCase())), [d, filter]);

  if (!d) return <Notice tone="info">{t.live.connection.connecting}</Notice>;
  if (!d.exists) return <Notice tone="info">{t.live.noSession}</Notice>;
  const canAct = held && !busy;
  const b = cur?.bidding;
  const lotLive = b && (b.status === "OPEN" || b.status === "CLOSING" || b.status === "PAUSED");
  const final = b && (b.status === "SOLD" || b.status === "UNSOLD" || b.status === "WITHDRAWN" || b.status === "CANCELLED");
  const sessionLive = d.status === "LIVE" || d.status === "PAUSED";

  const controls = (
    <div className={mode === "auctioneer" ? "f-auctioneer__btns" : "f-studio__controls"} data-testid="studio-controls">
      {d.status === "READY" || d.status === "PREPARING" ? (
        <Button onClick={() => void command("START")} disabled={!canAct} data-testid="cmd-START">
          {t.live.commands.START}
        </Button>
      ) : null}
      {sessionLive && (!cur || final) && next ? (
        <Button onClick={() => void command("OPEN_LOT", { lotNumber: next.lotNumber })} disabled={!canAct || d.status !== "LIVE"} data-testid="cmd-OPEN_NEXT">
          {t.live.openNext} · <bdi>{next.lotNumber}</bdi>
        </Button>
      ) : null}
      {lotLive ? (
        <>
          <Button variant={b.status === "CLOSING" ? "outline" : "primary"} onClick={() => void command("GOING_ONCE")} disabled={!canAct || b.status !== "OPEN" || !b.currentPrice} data-testid="cmd-GOING_ONCE">
            {t.live.commands.GOING_ONCE}
          </Button>
          <Button variant="outline" onClick={() => void command("GOING_TWICE")} disabled={!canAct || b.status !== "CLOSING" || b.closingStage !== 1} data-testid="cmd-GOING_TWICE">
            {t.live.commands.GOING_TWICE}
          </Button>
          <Button className="f-studio__sell" onClick={() => ask("SELL")} disabled={!canAct || b.status !== "CLOSING" || b.closingStage !== 2} data-testid="cmd-SELL">
            {t.live.commands.SELL}
          </Button>
          <Button variant="outline" onClick={() => ask("PASS")} disabled={!canAct} data-testid="cmd-PASS">
            {t.live.commands.PASS}
          </Button>
          <Button variant="outline" onClick={() => ask("WITHDRAW", { lotNumber: cur!.lotNumber })} disabled={!canAct}>
            {t.live.commands.WITHDRAW}
          </Button>
        </>
      ) : null}
      {final && cur && d.you.canCorrect && b?.status === "UNSOLD" ? (
        <Button variant="outline" onClick={() => ask("REOPEN", { lotNumber: cur.lotNumber })} disabled={!canAct}>
          {t.live.commands.REOPEN}
        </Button>
      ) : null}
      {d.status === "LIVE" ? (
        <Button variant="soft" onClick={() => void command("PAUSE")} disabled={!canAct} data-testid="cmd-PAUSE">
          {t.live.commands.PAUSE}
        </Button>
      ) : null}
      {d.status === "PAUSED" ? (
        <Button onClick={() => void command("RESUME")} disabled={!canAct} data-testid="cmd-RESUME">
          {t.live.commands.RESUME}
        </Button>
      ) : null}
      {sessionLive ? (
        <Button variant="soft" onClick={() => ask("END")} disabled={!canAct || Boolean(lotLive)} data-testid="cmd-END">
          {t.live.commands.END}
        </Button>
      ) : null}
    </div>
  );

  const head = (
    <div className="f-studio__head">
      <Badge tone={statusTone(d.status)}>
        <span data-testid="staff-session-status">{t.live.status[d.status]}</span>
      </Badge>
      {d.kind === "REHEARSAL" ? <Badge tone="brand">{t.live.rehearsalBadge}</Badge> : null}
      <Badge tone={d.broadcast.status === "LIVE" ? "live" : "neutral"}>{t.live.broadcast[d.broadcast.status]}</Badge>
      <span role="status">
        {t.live.realtime}: {t.live.connection[conn]}
      </span>
      {mode === "clerk" ? (
        <Button size="sm" variant="soft" onClick={() => setHelp(true)}>
          {t.live.shortcuts}
        </Button>
      ) : null}
    </div>
  );

  const confidential = cur?.staff;

  if (mode === "auctioneer") {
    return (
      <div data-testid="auctioneer-view">
        {head}
        <ControlBar d={d} t={t} base={base} clientId={clientId} reload={reload} />
        {d.warnings.map((w) => (
          <Notice key={w.code} tone={w.severity === "CRITICAL" ? "error" : w.severity === "WARNING" ? "warning" : "info"}>
            {t.live.warnings[w.code] ?? w.code}
          </Notice>
        ))}
        <div className="f-auctioneer">
          <div className="f-stack">
            {cur ? (
              <>
                <h2>
                  {t.live.lot} <bdi>{cur.lotNumber}</bdi> · {cur.title}
                </h2>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {cur.images[0] ? <img src={cur.images[0].url} alt={cur.images[0].alt} style={{ maxInlineSize: "100%", borderRadius: "var(--f-radius)" }} /> : null}
              </>
            ) : (
              <p>{t.live.waitingFirstLot}</p>
            )}
            {next ? (
              <p>
                {t.live.nextLot}: <bdi>{next.lotNumber}</bdi> · {next.title}
              </p>
            ) : null}
          </div>
          <div className="f-stack">
            <PriceBlock room={asRoom(d)} locale={locale} t={t} big />
            {confidential?.bids[0] ? (
              <p>
                {t.live.source[confidential.bids[0].source ?? "ONLINE"]}
                {confidential.bids[0].paddleNumber ? ` · ${t.live.paddle} ${confidential.bids[0].paddleNumber}` : ""}
              </p>
            ) : null}
            {confidential && confidential.reserve ? (
              <p>
                {t.live.reserve}: {confidential.reserveMet ? t.live.reserveMet : t.live.reserveNotMetShort}
              </p>
            ) : null}
            {held ? controls : <Notice tone="info">{t.live.readOnlyMode}</Notice>}
          </div>
        </div>
        {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
        <ConfirmDialog t={t} state={confirm} onClose={() => setConfirm(null)} onConfirm={(r) => void confirm?.run(r)} busy={busy} />
      </div>
    );
  }

  return (
    <div data-testid="clerk-studio">
      {head}
      <div className="f-studio">
        <Panel title={t.live.queue} headingLevel="h2">
          <label className="f-visually-hidden" htmlFor="queue-search">
            {t.live.searchLots}
          </label>
          <input id="queue-search" ref={searchRef} className="f-input" placeholder={t.live.searchLots} value={filter} onChange={(e) => setFilter(e.target.value)} />
          <ol className="f-live__list f-studio__queue" data-testid="studio-queue">
            {queue.map((q) => (
              <li key={q.lotNumber} aria-current={q.queueState === "ACTIVE"} data-lot={q.lotNumber} data-state={q.queueState}>
                <span className="f-live__grow">
                  <bdi>{q.position}</bdi>. <bdi>{q.lotNumber}</bdi> · {q.title}
                </span>
                <Badge tone={q.queueState === "ACTIVE" ? "live" : q.queueState === "DONE" ? "positive" : "neutral"}>{q.queueState === "DONE" ? t.live.lotStatus[q.status] : t.live.queueState[q.queueState]}</Badge>
                {q.phoneBidders ? <span title={t.live.phones}>☎ {q.phoneBidders}</span> : null}
                {held && q.queueState === "PENDING" ? (
                  <>
                    <Button size="sm" variant="soft" onClick={() => void queueAction("SKIP", q.lotNumber)} aria-label={`${t.live.skip} ${q.lotNumber}`}>
                      {t.live.skip}
                    </Button>
                    <Button size="sm" variant="soft" onClick={() => void queueAction("MOVE", q.lotNumber, q.position - 1)} aria-label={`${t.live.moveUp} ${q.lotNumber}`} disabled={q.position <= 1}>
                      ↑
                    </Button>
                    <Button size="sm" variant="soft" onClick={() => void queueAction("MOVE", q.lotNumber, q.position + 1)} aria-label={`${t.live.moveDown} ${q.lotNumber}`} disabled={q.position >= d.queue.length}>
                      ↓
                    </Button>
                  </>
                ) : null}
                {held && q.queueState === "SKIPPED" ? (
                  <>
                    <Button size="sm" variant="soft" onClick={() => void queueAction("RESTORE", q.lotNumber)}>
                      {t.live.restore}
                    </Button>
                    {d.status === "LIVE" && (!cur || final) ? (
                      <Button size="sm" onClick={() => void command("OPEN_LOT", { lotNumber: q.lotNumber })}>
                        {t.live.commands.OPEN_LOT}
                      </Button>
                    ) : null}
                  </>
                ) : null}
              </li>
            ))}
          </ol>
        </Panel>

        <div className="f-stack">
          <Panel title={cur ? `${t.live.lot} ${cur.lotNumber} · ${cur.title}` : t.live.currentLot}>
            <PriceBlock room={asRoom(d)} locale={locale} t={t} />
            {confidential ? (
              <dl className="f-kv" data-testid="studio-confidential">
                <dt>{t.live.leader}</dt>
                <dd>
                  {confidential.leader ? (
                    <>
                      {confidential.leader.name}
                      {confidential.leader.paddleNumber ? ` · ${t.live.paddle} ${confidential.leader.paddleNumber}` : ""}
                      {confidential.leader.source ? ` · ${t.live.source[confidential.leader.source]}` : ""}
                    </>
                  ) : (
                    "—"
                  )}
                </dd>
                <dt>{t.live.reserve}</dt>
                <dd>
                  {confidential.reserve ? (
                    <>
                      <Amount>{formatMoney(confidential.reserve, locale)}</Amount> · {confidential.reserveMet ? t.live.reserveMet : t.live.reserveNotMetShort}
                    </>
                  ) : (
                    t.live.noReserve
                  )}
                </dd>
                <dt>{t.live.instructions}</dt>
                <dd>
                  <bdi>{confidential.activeInstructions}</bdi>
                </dd>
              </dl>
            ) : null}
          </Panel>

          {cur && lotLive && d.you.canEnterFloorBids ? (
            <Panel title={t.live.floorBid}>
              <form className="f-form-grid" onSubmit={(e) => void floorBid(e)} data-testid="floor-bid-form">
                <Field id="floor-paddle" label={t.live.paddleNumber}>
                  <input id="floor-paddle" ref={paddleRef} className="f-input f-input--ltr" inputMode="numeric" value={paddle} onChange={(e) => setPaddle(e.target.value.toUpperCase())} />
                </Field>
                <Field id="floor-amount" label={t.live.amount}>
                  <input id="floor-amount" className="f-input f-input--ltr" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
                </Field>
                <div className="f-form-actions">
                  <Button type="submit" disabled={!canAct || !paddle} data-testid="floor-bid-submit">
                    {t.live.submitBid}
                  </Button>
                </div>
              </form>
            </Panel>
          ) : null}

          {confidential?.phoneAssignments.length && lotLive ? (
            <Panel title={t.live.phoneBid}>
              <ul className="f-live__list">
                {confidential.phoneAssignments.map((p) => (
                  <li key={p.id}>
                    <span className="f-live__grow">
                      ☎ {p.bidder.name} · {t.live.representative}: {p.staff.name} · {t.live.phoneStatus[p.status]}
                    </span>
                    <label className="f-visually-hidden" htmlFor={`ph-${p.id}`}>
                      {t.live.amount}
                    </label>
                    <input id={`ph-${p.id}`} className="f-input f-input--ltr" style={{ maxInlineSize: 120 }} value={phoneAmounts[p.id] ?? toMajor(nextMin, currency)} onChange={(e) => setPhoneAmounts((m) => ({ ...m, [p.id]: e.target.value }))} />
                    <Button size="sm" onClick={() => void phoneBid(p.id)} disabled={busy || !(p.staff.userId === d.you.userId || held)}>
                      {t.live.submitBid}
                    </Button>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}

          {confidential?.bids.length ? (
            <Panel title={t.live.bidHistory}>
              <div className="f-tablewrap">
                <table className="f-table" data-testid="studio-bids">
                  <tbody>
                    {confidential.bids.map((bid) => (
                      <tr key={`${bid.sequence}-${bid.occurredAt}`}>
                        <td className="f-table__num">
                          <Amount>{formatMoney(bid.amount, locale)}</Amount>
                        </td>
                        <td>{bid.source ? t.live.source[bid.source] : ""}</td>
                        <td>
                          {bid.bidderName ?? "—"}
                          {bid.paddleNumber ? ` · ${bid.paddleNumber}` : ""}
                        </td>
                        <td>{bid.enteredBy ?? ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          ) : null}
        </div>

        <div className="f-stack">
          <Panel title={t.live.control}>
            <ControlBar d={d} t={t} base={base} clientId={clientId} reload={reload} />
            {controls}
            {message ? (
              <Notice tone={message.tone}>
                <span data-testid="studio-message">{message.text}</span>
              </Notice>
            ) : null}
          </Panel>
          {d.warnings.length ? (
            <div className="f-studio__warn" data-testid="studio-warnings">
              {d.warnings.map((w) => (
                <Notice key={w.code} tone={w.severity === "CRITICAL" ? "error" : w.severity === "WARNING" ? "warning" : "info"}>
                  {t.live.warnings[w.code] ?? w.code}
                </Notice>
              ))}
            </div>
          ) : null}
          <Panel title={t.live.progress}>
            <div className="f-studio__stats">
              <Stat label={t.live.soldCount} value={<Amount>{d.progress.sold}</Amount>} />
              <Stat label={t.live.unsoldCount} value={<Amount>{d.progress.unsold}</Amount>} />
              <Stat label={t.live.withdrawnCount} value={<Amount>{d.progress.withdrawn}</Amount>} />
              <Stat label={t.live.remaining} value={<Amount>{d.progress.remaining}</Amount>} />
              <Stat label={t.live.viewers} value={d.metrics.mediaViewers === null ? t.live.notMeasured : <Amount>{d.metrics.mediaViewers}</Amount>} />
              <Stat label={t.live.subscribers} value={<Amount>{d.metrics.roomSubscribersThisInstance}</Amount>} />
              <Stat label={t.live.approvedBidders} value={<Amount>{d.metrics.approvedBidders}</Amount>} />
              <Stat label={t.live.backlog} value={d.metrics.outboxBacklog === null ? t.live.notMeasured : <Amount>{d.metrics.outboxBacklog}</Amount>} />
            </div>
          </Panel>
          {next ? (
            <Panel title={t.live.nextLot}>
              <p>
                <bdi>{next.lotNumber}</bdi> · {next.title}
              </p>
            </Panel>
          ) : null}
        </div>
      </div>

      <ConfirmDialog t={t} state={confirm} onClose={() => setConfirm(null)} onConfirm={(r) => void confirm?.run(r)} busy={busy} />
      <Dialog open={help} onClose={() => setHelp(false)} title={t.live.shortcuts} closeLabel={t.live.cancel}>
        <p>{t.live.shortcutHelp}</p>
        <table className="f-table">
          <tbody>
            {Object.keys(SHORTCUT_DEFAULTS).map((action) => (
              <tr key={action}>
                <td>{t.live.shortcutActions[action]}</td>
                <td>
                  <label className="f-visually-hidden" htmlFor={`sc-${action}`}>
                    {t.live.shortcutKey}
                  </label>
                  <input
                    id={`sc-${action}`}
                    className="f-input f-input--ltr"
                    style={{ maxInlineSize: 64 }}
                    maxLength={1}
                    value={shortcuts[action] ?? ""}
                    onChange={(e) => {
                      const key = e.target.value.toLowerCase();
                      if (key && Object.entries(shortcuts).some(([a, k]) => a !== action && k === key)) return;
                      saveShortcuts({ ...shortcuts, [action]: key });
                    }}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Button variant="outline" onClick={() => saveShortcuts(SHORTCUT_DEFAULTS)}>
          {t.live.shortcutReset}
        </Button>
      </Dialog>
    </div>
  );
}
