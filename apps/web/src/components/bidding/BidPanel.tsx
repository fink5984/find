"use client";

/**
 * Live bidding panel of the lot page (package 03). Uses only existing design-system pieces
 * (f-bidbox, Button, Field, Notice, Badge, Dialog, Amount) — no new visual language.
 *
 * Guarantees for the bidder:
 *  - the price shown always comes from the server (snapshot, ordered events or a committed command
 *    result); a bid is never shown as accepted before the server confirms it;
 *  - each action gets one idempotency key, kept in sessionStorage until its outcome is known, so a
 *    lost connection shows "pending" and the outcome is recovered (lookup by key) — never resent as
 *    a second bid;
 *  - the submit buttons are disabled while a command is pending or the view is not synchronised.
 */
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { parseDecimalToMinor, type BidCommandResultDto, type LotBiddingSnapshotDto, type MyLotStatusDto, type MyParticipationDto, type PublicAuctionEventDto, type PublicEventsPageDto } from "@find/contracts";
import { Amount, Badge, Button, buttonClass, Dialog, Field, Notice } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { formatMoney } from "@/i18n/format";
import { applyLotEvent, applyLotEvents, newCommandKey, newerSnapshot } from "@/lib/bidding-sync";

type Kind = "bid" | "max" | "cancel";
interface Pending {
  key: string;
  kind: Kind;
  amountMinor: string | null;
}
interface Outcome {
  tone: "success" | "error" | "warning" | "info";
  text: string;
}

const RECOVERY_INTERVAL_MS = 1500;

export function BidPanel({ locale, houseSlug, auctionSlug, lotNumber, initial, signedIn }: { locale: Locale; houseSlug: string; auctionSlug: string; lotNumber: string; initial: LotBiddingSnapshotDto; signedIn: boolean }) {
  const t = getDictionary(locale);
  const base = `/api/v1/houses/${encodeURIComponent(houseSlug)}/auctions/${encodeURIComponent(auctionSlug)}`;
  const lotBase = `${base}/lots/${encodeURIComponent(lotNumber)}`;
  const storageKey = `find:pending:${houseSlug}/${auctionSlug}/${lotNumber}`;

  const [snap, setSnap] = useState(initial);
  const snapRef = useRef(initial);
  const [live, setLive] = useState<"connecting" | "live" | "offline">("connecting");
  const [synced, setSynced] = useState(true);
  const [me, setMe] = useState<MyLotStatusDto | null>(null);
  const [participation, setParticipation] = useState<MyParticipationDto | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [confirm, setConfirm] = useState<{ kind: Kind; amountMinor: string | null } | null>(null);
  const [bidText, setBidText] = useState("");
  const [maxText, setMaxText] = useState("");

  const update = useCallback((next: LotBiddingSnapshotDto) => {
    const merged = newerSnapshot(snapRef.current, next);
    snapRef.current = merged;
    setSnap(merged);
  }, []);

  /* ---------------- authoritative refresh (snapshot + events after our sequence) ---------------- */
  const resync = useCallback(async () => {
    try {
      const res = await fetch(`${lotBase}/bidding`, { cache: "no-store", credentials: "same-origin" });
      if (!res.ok) throw new Error(String(res.status));
      update((await res.json()) as LotBiddingSnapshotDto);
      setSynced(true);
    } catch {
      setSynced(false);
    }
  }, [lotBase, update]);

  const fillGap = useCallback(
    async (after: number) => {
      try {
        const res = await fetch(`${lotBase}/events?after=${after}&limit=500`, { cache: "no-store" });
        const page = (await res.json()) as PublicEventsPageDto;
        const r = applyLotEvents(snapRef.current, page.events);
        update(r.snapshot);
        if (r.gap || page.hasMore) await resync();
      } catch {
        await resync();
      }
    },
    [lotBase, resync, update],
  );

  const refreshMe = useCallback(async () => {
    if (!signedIn) return;
    try {
      const [lot, part] = await Promise.all([fetch(`${lotBase}/me`, { cache: "no-store" }), fetch(`${base}/me`, { cache: "no-store" })]);
      if (lot.ok) setMe((await lot.json()) as MyLotStatusDto);
      if (part.ok) setParticipation((await part.json()) as MyParticipationDto);
    } catch {
      /* private status is refreshed again on the next notification */
    }
  }, [base, lotBase, signedIn]);

  /* ---------------- public realtime stream (notification only) ---------------- */
  useEffect(() => {
    if (typeof EventSource === "undefined") return; // no stream: the panel stays "synchronising"
    const source = new EventSource(`${base}/stream`);
    let poll: ReturnType<typeof setInterval> | null = null;
    source.onopen = () => {
      setLive("live");
      if (poll) clearInterval(poll);
      poll = null;
      void resync(); // anything missed while disconnected
    };
    source.onerror = () => {
      setLive("offline");
      // Fallback while the stream reconnects: periodic authoritative refresh.
      if (!poll) poll = setInterval(() => void resync(), 5000);
    };
    source.addEventListener("auction-event", (msg) => {
      const event = JSON.parse((msg as MessageEvent<string>).data) as PublicAuctionEventDto;
      if (event.lotNumber === null) {
        void resync(); // auction-level change (pause/resume/start…)
        return;
      }
      const r = applyLotEvent(snapRef.current, event);
      if (r.kind === "applied") update(r.snapshot);
      else if (r.kind === "gap") void fillGap(r.after);
    });
    return () => {
      source.close();
      if (poll) clearInterval(poll);
    };
  }, [base, fillGap, resync, update]);

  /* ---------------- private status stream (own lots only) ---------------- */
  useEffect(() => {
    if (!signedIn || typeof EventSource === "undefined") return;
    const source = new EventSource(`${base}/me/stream`);
    source.onopen = () => void refreshMe(); // initial load and after every reconnect
    source.addEventListener("bidder-status", (msg) => {
      const data = JSON.parse((msg as MessageEvent<string>).data) as { lotNumber: string };
      if (data.lotNumber === lotNumber) void refreshMe();
    });
    return () => source.close();
  }, [base, lotNumber, refreshMe, signedIn]);

  /* ---------------- command outcome handling ---------------- */
  const finish = useCallback(
    (result: BidCommandResultDto, kind: Kind) => {
      update(result.lot);
      setMe(result.you);
      sessionStorage.removeItem(storageKey);
      setPending(null);
      if (result.outcome === "ACCEPTED") {
        setOutcome({ tone: "success", text: kind === "max" ? t.bidding.maxAccepted : kind === "cancel" ? t.bidding.maxCancelled : t.bidding.accepted });
        setBidText("");
        setMaxText("");
      } else {
        setOutcome({ tone: "error", text: `${t.bidding.rejected}: ${t.codes[result.code ?? "generic"] ?? t.codes.generic}` });
      }
      void refreshMe();
    },
    [refreshMe, storageKey, t, update],
  );

  /** Polls the committed outcome of a command whose response was lost. */
  const recover = useCallback(
    async (p: Pending) => {
      setOutcome({ tone: "warning", text: t.bidding.pendingRecovery });
      for (let i = 0; i < 40; i++) {
        try {
          const res = await fetch(`${base}/commands/${encodeURIComponent(p.key)}`, { cache: "no-store" });
          if (res.ok) {
            const body = (await res.json()) as { found: boolean; result: BidCommandResultDto | null };
            if (body.found && body.result) return finish(body.result, p.kind);
          }
        } catch {
          /* still offline */
        }
        await new Promise((r) => setTimeout(r, RECOVERY_INTERVAL_MS));
      }
      // Never committed (the request did not reach the server): safe to try again with a new key.
      sessionStorage.removeItem(storageKey);
      setPending(null);
      setOutcome({ tone: "info", text: t.codes.network });
    },
    [base, finish, storageKey, t],
  );

  // A command left pending by a reload or crash is recovered by its key, never resent.
  useEffect(() => {
    if (!signedIn) return;
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return;
    const p = JSON.parse(raw) as Pending;
    void Promise.resolve().then(() => {
      setPending(p);
      return recover(p);
    });
  }, [recover, signedIn, storageKey]);

  const send = async (kind: Kind, amountMinor: string | null) => {
    const p: Pending = { key: newCommandKey(), kind, amountMinor };
    sessionStorage.setItem(storageKey, JSON.stringify(p));
    setPending(p);
    setOutcome({ tone: "info", text: t.bidding.pending });
    const url = kind === "bid" ? `${lotBase}/bids` : kind === "max" ? `${lotBase}/max-bid` : `${lotBase}/max-bid/cancel`;
    const body = kind === "bid" ? { amountMinor, currency: snap.currency, idempotencyKey: p.key } : kind === "max" ? { maxAmountMinor: amountMinor, currency: snap.currency, idempotencyKey: p.key } : { idempotencyKey: p.key };
    let res: Response;
    try {
      res = await fetch(url, { method: kind === "max" ? "PUT" : "POST", credentials: "same-origin", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });
    } catch {
      return recover(p); // connection lost: the server may have committed — find out by key
    }
    const data = (await res.json().catch(() => null)) as (BidCommandResultDto & { error?: { code: string; details?: { issue: string }[] }; result?: BidCommandResultDto }) | null;
    if (res.ok && data) return finish(data, kind);
    if (data?.result) return finish(data.result, kind);
    if (res.status >= 500 || res.status === 0) return recover(p);
    // Refused before processing (validation, rate limit, not signed in): nothing was committed.
    sessionStorage.removeItem(storageKey);
    setPending(null);
    const code = data?.error?.details?.[0]?.issue ?? data?.error?.code ?? "generic";
    setOutcome({ tone: "error", text: `${t.bidding.rejected}: ${t.codes[code] ?? t.codes[data?.error?.code ?? "generic"] ?? t.codes.generic}` });
  };

  const ask = (kind: Kind, text: string) => (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (kind === "cancel") return setConfirm({ kind, amountMinor: null });
    const minor = parseDecimalToMinor(text, 2);
    if (!minor || minor === "0") return setOutcome({ tone: "error", text: t.bidding.invalidAmount });
    setConfirm({ kind, amountMinor: minor });
  };

  /* ---------------- rendering ---------------- */
  const money = (amountMinor: string) => formatMoney({ amountMinor, currency: snap.currency }, locale);
  const advance = snap.acceptingAdvanceBids;
  const canBid = snap.acceptingBids || advance;
  const eligible = participation?.eligible ?? false;
  const busy = pending !== null || !synced;
  const statusNotice = useMemo(() => {
    if (snap.status === "SOLD" && snap.hammerPrice)
      return (
        <>
          {t.bidding.closedSold} <Amount>{formatMoney(snap.hammerPrice, locale)}</Amount>
        </>
      );
    if (snap.status === "UNSOLD" || snap.status === "CANCELLED") return t.bidding.closedUnsold;
    if (snap.status === "WITHDRAWN") return t.bidding.closedWithdrawn;
    if (snap.status === "CLOSING") return t.bidding.closing;
    if (advance) return t.bidding.advanceOpen;
    if (!canBid && (snap.status === "OPEN" || snap.status === "PAUSED")) return t.bidding.auctionPaused;
    if (!canBid) return t.bidding.notOpen;
    return null;
  }, [advance, canBid, locale, snap, t]);

  return (
    <div className="f-bidbox" data-testid="bid-box" aria-live="polite">
      <div className="f-eyebrow">{snap.currentPrice ? t.bidding.currentBid : t.bidding.openingBid}</div>
      <strong className="f-bidbox__amount" data-testid="current-price">
        <Amount>{formatMoney(snap.currentPrice ?? snap.openingBid, locale)}</Amount>
      </strong>
      <p>
        {snap.bidCount ? t.bidding.bids(snap.bidCount) : t.bidding.noBidsYet}
        {snap.nextMinimumBid ? (
          <>
            {" · "}
            {t.bidding.nextMinimum} <Amount>{formatMoney(snap.nextMinimumBid, locale)}</Amount>
          </>
        ) : null}
      </p>
      <div className="f-detail__badges">
        {snap.reserveStatus === "MET" ? <Badge tone="positive">{t.bidding.reserveMet}</Badge> : null}
        {snap.reserveStatus === "NOT_MET" ? <Badge tone="neutral">{t.bidding.reserveNotMet}</Badge> : null}
        {me?.won ? <Badge tone="positive">{t.bidding.won}</Badge> : me?.leading ? <Badge tone="live">{t.bidding.leading}</Badge> : me?.outbid ? <Badge tone="negative">{t.bidding.outbid}</Badge> : null}
      </div>

      {statusNotice ? (
        <div className="f-bidbox__notice" role="note">
          <span>{statusNotice}</span>
        </div>
      ) : null}

      {canBid && !signedIn ? (
        <Link className={buttonClass({ block: true })} href={`/${locale}/login?next=${encodeURIComponent(`/${locale}/houses/${houseSlug}/auctions/${auctionSlug}/lots/${lotNumber}`)}`}>
          {t.bidding.signIn}
        </Link>
      ) : null}
      {canBid && signedIn && participation && !eligible ? (
        <Notice tone="warning">
          {t.bidding.registrationNeeded}{" "}
          <Link href={`/${locale}/houses/${houseSlug}/auctions/${auctionSlug}`}>{t.bidding.toRegistration}</Link>
        </Notice>
      ) : null}

      {canBid && signedIn && eligible ? (
        <>
          <form className="f-form" onSubmit={ask("bid", bidText)} data-testid="bid-form">
            <Field id={`bid-${lotNumber}`} label={t.bidding.yourBid}>
              <input id={`bid-${lotNumber}`} className="f-input f-input--ltr" inputMode="decimal" autoComplete="off" dir="ltr" value={bidText} placeholder={snap.nextMinimumBid ? money(snap.nextMinimumBid.amountMinor) : ""} onChange={(e) => setBidText(e.target.value)} />
            </Field>
            <Button type="submit" block disabled={busy} data-testid="bid-button">
              {advance ? t.bidding.placeAdvanceBid : t.bidding.placeBid}
            </Button>
          </form>
          <details className="f-form">
            <summary>{t.bidding.maxTitle}</summary>
            <p className="f-bidbox__hint">{t.bidding.maxHint}</p>
            {me?.maxBid ? (
              <p>
                {t.bidding.yourMax}: <Amount>{formatMoney(me.maxBid, locale)}</Amount>
              </p>
            ) : null}
            <form onSubmit={ask("max", maxText)}>
              <Field id={`max-${lotNumber}`} label={t.bidding.maxAmount}>
                <input id={`max-${lotNumber}`} className="f-input f-input--ltr" inputMode="decimal" autoComplete="off" dir="ltr" value={maxText} onChange={(e) => setMaxText(e.target.value)} />
              </Field>
              <Button type="submit" variant="outline" block disabled={busy}>
                {t.bidding.setMax}
              </Button>
            </form>
            {me?.maxBid && !me.leading ? (
              <form onSubmit={ask("cancel", "")}>
                <Button type="submit" variant="soft" block disabled={busy}>
                  {t.bidding.cancelMax}
                </Button>
              </form>
            ) : null}
          </details>
        </>
      ) : null}

      {outcome ? (
        <Notice tone={outcome.tone}>
          {outcome.text}
        </Notice>
      ) : null}
      <p className="f-bidbox__hint">
        {!synced ? t.bidding.syncing : live === "live" ? t.bidding.live : live === "offline" ? t.bidding.offline : t.bidding.syncing}
        {" · "}
        {t.lot.premiumNote}
      </p>

      <Dialog open={confirm !== null} onClose={() => setConfirm(null)} title={t.bidding.confirmTitle} closeLabel={t.bidding.cancel}>
        {confirm ? (
          <div className="f-stack">
            {confirm.kind === "cancel" ? (
              <p>{t.bidding.cancelMax}?</p>
            ) : (
              <p>
                {confirm.kind === "max" ? t.bidding.confirmMax : t.bidding.confirmBid} <Amount>{money(confirm.amountMinor!)}</Amount>
              </p>
            )}
            {confirm.kind === "bid" ? <p className="f-muted">{t.bidding.confirmNote}</p> : null}
            <div className="f-form-actions">
              <Button variant="outline" onClick={() => setConfirm(null)}>
                {t.bidding.cancel}
              </Button>
              <Button
                data-testid="confirm-bid"
                disabled={busy}
                onClick={() => {
                  const c = confirm;
                  setConfirm(null);
                  void send(c.kind, c.amountMinor);
                }}
              >
                {t.bidding.confirm}
              </Button>
            </div>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
