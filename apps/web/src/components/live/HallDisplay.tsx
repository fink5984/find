"use client";

/**
 * Auction Hall Display (package 04): full-screen, display-only, readable from a distance.
 * Authorised by a revocable display secret carried in the URL fragment (never sent in a URL to
 * the server or logged); it cannot submit any command. Video mode is muted by default to avoid
 * audio feedback in the same hall as the broadcaster.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { HallDisplayStateDto, MediaTokenDto } from "@find/contracts";
import { Amount, Notice } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { formatMoney } from "@/i18n/format";
import { openEventStream, type StreamStatus } from "@/lib/event-stream";
import { closingCall } from "@/lib/live-sync";
import { VideoPlayer } from "./VideoPlayer";

const KEY = "find:hall-token";

const noSubscribe = () => () => undefined;
function readHallToken(): string | null {
  return /token=([A-Za-z0-9_-]{20,100})/.exec(window.location.hash)?.[1] ?? window.sessionStorage.getItem(KEY);
}

export function HallDisplay({ locale }: { locale: Locale }) {
  const t = getDictionary(locale);
  // The display secret arrives in the URL fragment (never sent to servers or logs). It is read on
  // the client only (server snapshot: null), then moved to session storage and removed from the URL.
  const token = useSyncExternalStore(noSubscribe, readHallToken, () => null);
  useEffect(() => {
    if (token && /token=/.test(window.location.hash)) {
      window.sessionStorage.setItem(KEY, token);
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, [token]);
  const [state, setState] = useState<HallDisplayStateDto | null>(null);
  const [denied, setDenied] = useState(false);
  const [conn, setConn] = useState<StreamStatus>("connecting");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);


  const load = useCallback(async () => {
    if (!token) return;
    const res = await fetch("/api/v1/live/display/state", { cache: "no-store", headers: { "x-display-token": token } }).catch(() => null);
    if (!res) return;
    if (res.status === 403) {
      setDenied(true);
      return;
    }
    if (res.ok) setState((await res.json()) as HallDisplayStateDto);
  }, [token]);

  useEffect(() => {
    if (!token) return;
    const first = setTimeout(() => void load(), 0);
    const stop = openEventStream("/api/v1/live/display/stream", {
      headers: { "x-display-token": token },
      onStatus: setConn,
      onReconnected: () => void load(),
      onMessage: () => {
        if (timer.current) return;
        timer.current = setTimeout(() => {
          timer.current = null;
          void load();
        }, 60);
      },
    });
    const poll = setInterval(() => void load(), 15_000);
    return () => {
      clearTimeout(first);
      stop();
      clearInterval(poll);
    };
  }, [token, load]);

  const fetchToken = useCallback(async (): Promise<MediaTokenDto> => {
    const res = await fetch("/api/v1/live/display/media-token", { method: "POST", headers: { "x-display-token": token ?? "", "content-type": "application/json" }, body: "{}" });
    if (!res.ok) throw new Error(String(res.status));
    return (await res.json()) as MediaTokenDto;
  }, [token]);

  if (denied || (token === null && typeof window !== "undefined" && !window.location.hash)) {
    return (
      <div className="f-hall">
        <span />
        <Notice tone="error">{t.live.hallToken}</Notice>
        <span />
      </div>
    );
  }
  if (!state) return <div className="f-hall" aria-busy="true" />;
  const lot = state.currentLot;
  const b = lot?.bidding;
  const call = b ? closingCall(b.status, b.closingStage) : null;
  const mode = state.mode;
  const final = b && (b.status === "SOLD" || b.status === "UNSOLD" || b.status === "WITHDRAWN");

  const priceSide = b ? (
    <div className="f-stack" data-testid="hall-price">
      <div className="f-hall__lot">
        {t.live.lot} <bdi>{lot!.lotNumber}</bdi>
      </div>
      {mode !== "PRICE" ? null : <div className="f-hall__lottitle">{lot!.title}</div>}
      <div className="f-hall__price">{b.currentPrice ? <Amount>{formatMoney(b.currentPrice, locale)}</Amount> : t.live.noBidsYet}</div>
      {b.nextMinimumBid && !final ? (
        <div className="f-hall__next">
          {t.live.nextBid}: <Amount>{formatMoney(b.nextMinimumBid, locale)}</Amount>
        </div>
      ) : null}
      {call ? <div className="f-hall__call">{t.live[call]}</div> : null}
      {final ? <div className="f-hall__call">{b.outcome === "RESERVE_NOT_MET" ? t.live.reserveNotMet : t.live.lotStatus[b.status]}</div> : null}
    </div>
  ) : (
    <div className="f-hall__lottitle">{state.status === "COMPLETED" ? t.live.completed : t.live.waitingFirstLot}</div>
  );

  return (
    <div className="f-hall" data-testid="hall-display" data-mode={mode} data-status={state.status}>
      <div className="f-hall__head">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {state.house.logoUrl ? <img src={state.house.logoUrl} alt="" /> : null}
        <span>{state.house.name}</span>
        <span>·</span>
        <span>{state.auction.title}</span>
      </div>
      <div className={`f-hall__body${mode === "PRICE" ? " f-hall__body--price" : mode === "IMAGE" ? " f-hall__body--image" : ""}`}>
        {mode !== "PRICE" ? (
          <div className="f-stack">
            {mode === "VIDEO" ? (
              <VideoPlayer t={t} broadcast={state.broadcast} fetchToken={fetchToken} startMuted testId="hall-video" />
            ) : (
              <div className="f-hall__image">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {lot?.image ? <img src={lot.image.url} alt={lot.image.alt} /> : null}
              </div>
            )}
            {lot ? <div className="f-hall__lottitle">{lot.title}</div> : null}
          </div>
        ) : null}
        {mode !== "IMAGE" ? priceSide : null}
      </div>
      <div className="f-hall__foot">
        <span>{state.status === "PAUSED" ? t.live.pausedNotice : t.live.status[state.status]}</span>
        <span role="status">{t.live.connection[conn]}</span>
      </div>
    </div>
  );
}
