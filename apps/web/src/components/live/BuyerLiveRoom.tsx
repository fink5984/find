"use client";

/**
 * Buyer Live Room (package 04). The video player is mounted ONCE for the session: lot changes,
 * bids and price updates only re-render the lot/bidding subtrees. Bidding reuses the Phase 03
 * BidPanel (idempotent commands, pending-outcome recovery, server-confirmed results only).
 */
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LiveLotCardDto, LiveRoomDto, LotDetailDto, MediaTokenDto, MyLotStatusDto } from "@find/contracts";
import { Amount, Badge, Button, buttonClass, Notice, Panel } from "@find/ui";
import { BidPanel } from "@/components/bidding/BidPanel";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { formatEstimate, formatMoney } from "@/i18n/format";
import { openEventStream } from "@/lib/event-stream";
import { closingCall } from "@/lib/live-sync";
import { apiPath, routes } from "@/lib/routes";
import { type LiveSignal, useFavorites, useLiveRoom, useNotificationSound } from "./useLive";
import { VideoPlayer } from "./VideoPlayer";

export function statusTone(status: string): "live" | "positive" | "negative" | "neutral" | "brand" {
  return status === "LIVE" ? "live" : status === "PAUSED" ? "negative" : status === "COMPLETED" ? "positive" : "neutral";
}

export function LotGallery({ images, title, t }: { images: LiveRoomDto["currentLot"] extends infer C ? (C extends { images: infer I } ? I : never) : never; title: string; t: ReturnType<typeof getDictionary> }) {
  const [idx, setIdx] = useState(0);
  const [zoom, setZoom] = useState(false);
  const img = images[Math.min(idx, images.length - 1)];
  return (
    <div className="f-live__gallery">
      <div className={zoom ? "f-live__gallery-main f-live__gallery-main--zoom" : "f-live__gallery-main"}>
        {img ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={img.url} alt={img.alt || title} width={img.width} height={img.height} onClick={() => setZoom((z) => !z)} />
        ) : (
          <span aria-hidden="true">—</span>
        )}
      </div>
      {images.length > 1 ? (
        <div className="f-live__thumbs" role="group" aria-label={t.live.lotDetails}>
          {images.map((im, i) => (
            <button key={im.url} type="button" aria-current={i === idx} aria-label={`${title} ${i + 1}`} onClick={() => setIdx(i)}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={im.thumbnailUrl ?? im.url} alt="" />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function PriceBlock({ room, locale, t, big = false }: { room: LiveRoomDto; locale: Locale; t: ReturnType<typeof getDictionary>; big?: boolean }) {
  const cur = room.currentLot;
  if (!cur) return <p>{room.status === "COMPLETED" ? t.live.completed : t.live.waitingFirstLot}</p>;
  const b = cur.bidding;
  const call = closingCall(b.status, b.closingStage);
  return (
    <div className="f-live__price" data-testid="live-price-block" data-lot={cur.lotNumber} data-status={b.status} data-stage={b.closingStage}>
      <span className="f-live__price-label">{b.status === "SOLD" ? t.live.hammer : t.live.currentPrice}</span>
      <span className={big ? "f-auctioneer__price" : "f-live__price-value"} data-testid="live-current-price">
        {b.currentPrice ? <Amount>{formatMoney(b.currentPrice, locale)}</Amount> : t.live.noBidsYet}
      </span>
      {b.nextMinimumBid ? (
        <span className={big ? "f-auctioneer__next" : "f-live__next"} data-testid="live-next-bid">
          {t.live.nextBid}: <Amount>{formatMoney(b.nextMinimumBid, locale)}</Amount>
        </span>
      ) : null}
      <span>
        <Badge tone={b.status === "SOLD" ? "positive" : b.status === "OPEN" || b.status === "CLOSING" ? "live" : "neutral"}>{t.live.lotStatus[b.status]}</Badge>{" "}
        {call ? (
          <span className={call === "goingTwice" ? "f-live__call f-live__call--twice" : "f-live__call"} data-testid="closing-call" role="status">
            {t.live[call]}
          </span>
        ) : null}
        {b.outcome === "RESERVE_NOT_MET" ? <Badge tone="negative">{t.live.reserveNotMet}</Badge> : null}
        {b.reserveStatus === "NOT_MET" && b.status !== "UNSOLD" ? <Badge tone="neutral">{t.live.reserveNotMet}</Badge> : null}
      </span>
    </div>
  );
}

function LotList({ items, locale, t, favs, onFav, onView, testId }: { items: LiveLotCardDto[]; locale: Locale; t: ReturnType<typeof getDictionary>; favs: string[]; onFav: (n: string) => void; onView: (n: string) => void; testId: string }) {
  return (
    <ul className="f-live__list" data-testid={testId}>
      {items.map((l) => (
        <li key={l.lotNumber}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {l.primaryImage ? <img src={l.primaryImage.thumbnailUrl ?? l.primaryImage.url} alt="" /> : null}
          <button type="button" className="f-live__grow f-linkbtn" onClick={() => onView(l.lotNumber)}>
            <bdi>{l.lotNumber}</bdi> · {l.title}
          </button>
          {l.hammerPrice ? <Amount>{formatMoney(l.hammerPrice, locale)}</Amount> : l.status !== "QUEUED" && l.status !== "PRE_BIDDING" ? <Badge tone="neutral">{t.live.lotStatus[l.status]}</Badge> : null}
          <Button size="sm" variant="soft" aria-pressed={favs.includes(l.lotNumber)} aria-label={favs.includes(l.lotNumber) ? t.live.removeFavorite : t.live.addFavorite} onClick={() => onFav(l.lotNumber)}>
            {favs.includes(l.lotNumber) ? "★" : "☆"}
          </Button>
        </li>
      ))}
    </ul>
  );
}

export function BuyerLiveRoom({ locale, houseSlug, auctionSlug, initial, signedIn, preview = false }: { locale: Locale; houseSlug: string; auctionSlug: string; initial: LiveRoomDto | null; signedIn: boolean; preview?: boolean }) {
  const t = getDictionary(locale);
  const pubBase = apiPath.publicLive(houseSlug, auctionSlug);
  const staffBase = apiPath.live(houseSlug, auctionSlug);
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);
  const sound = useNotificationSound();
  const { favs, toggle } = useFavorites(`${houseSlug}/${auctionSlug}`);
  const [viewing, setViewing] = useState<string | null>(null);
  const [preview_, setPreviewLot] = useState<LotDetailDto | null>(null);
  const me = useRef<MyLotStatusDto | null>(null);

  const toast = useCallback(
    (text: string, ping = false) => {
      const id = Date.now() + Math.random();
      setToasts((cur) => [...cur.slice(-3), { id, text }]);
      setTimeout(() => setToasts((cur) => cur.filter((x) => x.id !== id)), 6_000);
      if (ping) sound.play();
    },
    [sound],
  );

  const onSignal = useCallback(
    (s: LiveSignal) => {
      if (s.kind === "live") {
        if (s.type === "SessionPaused") toast(t.live.notify.paused);
        if (s.type === "SessionResumed") toast(t.live.notify.resumed);
        if (s.type === "SessionCompleted") toast(t.live.notify.completed);
        if (s.type === "BroadcastStatusChanged" && (s.payload.status === "RECONNECTING" || s.payload.status === "OFFLINE") && s.payload.previous === "LIVE") toast(t.live.notify.broadcastLost);
      } else if (s.type === "LotClosingStarted" && s.lotNumber) {
        toast(t.live.notify.closing(s.lotNumber), favs.includes(s.lotNumber));
      }
    },
    [toast, t, favs],
  );

  const { room, conn } = useLiveRoom({ snapshotUrl: preview ? `${staffBase}/room` : pubBase, streamUrl: preview ? `${staffBase}/stream` : `${pubBase}/stream`, initial, onSignal });

  const fetchToken = useCallback(async (): Promise<MediaTokenDto> => {
    const res = await fetch(preview ? `${staffBase}/broadcast/viewer-token` : `${pubBase}/media-token`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: "{}" });
    if (!res.ok) throw new Error(String(res.status));
    return (await res.json()) as MediaTokenDto;
  }, [preview, staffBase, pubBase]);

  // Personal status notifications (signed-in buyers): outbid / leading / won.
  const currentLotNumber = room?.currentLot?.lotNumber ?? null;
  useEffect(() => {
    if (!signedIn || preview) return;
    const base = apiPath.publicAuction(houseSlug, auctionSlug);
    const stop = openEventStream(`${base}/me/stream`, {
      onStatus: () => undefined,
      onMessage: async (m) => {
        const lot = (m.data as { lotNumber?: string }).lotNumber;
        if (!lot) return;
        try {
          const res = await fetch(`${base}/lots/${encodeURIComponent(lot)}/me`, { cache: "no-store", credentials: "same-origin" });
          if (!res.ok) return;
          const next = (await res.json()) as MyLotStatusDto;
          const prev = me.current?.lotNumber === lot ? me.current : null;
          if (next.won && !prev?.won) toast(t.live.notify.won(lot), true);
          else if (prev?.leading && next.outbid) toast(t.live.notify.outbid(lot), true);
          else if (!prev?.leading && next.leading) toast(t.live.notify.leading(lot));
          me.current = next;
        } catch {
          /* ignore */
        }
      },
    });
    return stop;
  }, [signedIn, preview, houseSlug, auctionSlug, toast, t]);

  // Favourite lot approaching (the next lot in the queue).
  const nextUp = room?.upcoming[0]?.lotNumber ?? null;
  const announced = useRef<string | null>(null);
  useEffect(() => {
    if (nextUp && favs.includes(nextUp) && announced.current !== nextUp) {
      announced.current = nextUp;
      toast(t.live.notify.favoriteNext(nextUp), true);
    }
  }, [nextUp, favs, toast, t]);

  useEffect(() => {
    if (!viewing) {
      setPreviewLot(null);
      return;
    }
    let off = false;
    void fetch(`${apiPath.publicAuction(houseSlug, auctionSlug)}/lots/${encodeURIComponent(viewing)}`, { credentials: "same-origin" })
      .then((r) => (r.ok ? (r.json() as Promise<LotDetailDto>) : null))
      .then((d) => {
        if (!off) setPreviewLot(d);
      });
    return () => {
      off = true;
    };
  }, [viewing, houseSlug, auctionSlug]);

  if (!room) return <Notice tone="info">{t.live.connection.connecting}</Notice>;
  const cur = room.currentLot;
  const p = room.progress;

  return (
    <div className="f-live" data-testid="buyer-live-room" data-session-sequence={room.sequence}>
      <header className="f-live__bar">
        <div className="f-live__house">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {room.house.logoUrl ? <img src={room.house.logoUrl} alt="" /> : null}
          <div>
            <div className="f-live__price-label">{room.house.name}</div>
            <h1 className="f-live__title">{room.auction.title}</h1>
          </div>
        </div>
        <div className="f-live__meta">
          <Badge tone={statusTone(room.status)}>
            <span data-testid="live-session-status">{t.live.status[room.status]}</span>
          </Badge>
          {p.currentPosition ? <span>{t.live.lotOf(p.currentPosition, p.total)}</span> : null}
          <span role="status" data-testid="live-connection">
            {t.live.connection[conn]}
          </span>
          <Button size="sm" variant="soft" aria-pressed={sound.on} onClick={sound.toggle}>
            {sound.on ? t.live.notify.soundsOn : t.live.notify.soundsOff}
          </Button>
        </div>
      </header>

      {preview ? <Notice tone="info">{t.live.buyerPreview}</Notice> : null}
      {room.status === "PAUSED" ? <Notice tone="warning">{t.live.pausedNotice}</Notice> : null}
      {room.status === "PREPARING" || room.status === "READY" ? <Notice tone="info">{t.live.sessionNotLive}</Notice> : null}
      {room.status === "COMPLETED" ? <Notice tone="success">{t.live.completed}</Notice> : null}
      {conn === "reconnecting" || conn === "offline" ? <Notice tone="warning">{t.live.connection[conn]}</Notice> : null}

      <div className="f-live__grid">
        <div className="f-live__main">
          {/* Mounted once for the whole session — never keyed by lot. */}
          <VideoPlayer t={t} broadcast={room.broadcast} fetchToken={fetchToken} sticky />

          {viewing && preview_ ? (
            <Panel
              title={
                <>
                  <bdi>{preview_.lotNumber}</bdi> · {preview_.title}
                </>
              }
              action={
                <Button size="sm" onClick={() => setViewing(null)} data-testid="back-to-current">
                  {t.live.backToCurrent}
                </Button>
              }
            >
              <Notice tone="info">
                {t.live.browsing} <bdi>{cur?.lotNumber ?? "—"}</bdi>
              </Notice>
              <div className="f-live__lotcard">
                <LotGallery images={preview_.images} title={preview_.title} t={t} />
                <div>
                  {formatEstimate(preview_.estimateLow, preview_.estimateHigh, locale) ? (
                    <p>
                      {t.live.estimate}: <Amount>{formatEstimate(preview_.estimateLow, preview_.estimateHigh, locale)}</Amount>
                    </p>
                  ) : null}
                  {preview_.description ? <p>{preview_.description}</p> : null}
                  <Link className={buttonClass({ variant: "outline", size: "sm" })} href={routes.lot(locale, houseSlug, auctionSlug, preview_.lotNumber)} target="_blank">
                    {t.live.lotDetails}
                  </Link>
                </div>
              </div>
            </Panel>
          ) : cur ? (
            <Panel
              title={
                <>
                  {t.live.lot} <bdi>{cur.lotNumber}</bdi> · {cur.title}
                </>
              }
              action={
                <Button size="sm" variant="soft" aria-pressed={favs.includes(cur.lotNumber)} onClick={() => toggle(cur.lotNumber)}>
                  {favs.includes(cur.lotNumber) ? `★ ${t.live.removeFavorite}` : `☆ ${t.live.addFavorite}`}
                </Button>
              }
            >
              <div className="f-live__lotcard" data-testid="live-current-lot" data-lot={cur.lotNumber}>
                <LotGallery key={cur.lotNumber} images={cur.images} title={cur.title} t={t} />
                <div>
                  <dl className="f-kv">
                    <dt>{t.live.openingPrice}</dt>
                    <dd>
                      <Amount>{formatMoney(cur.startingPrice, locale)}</Amount>
                    </dd>
                    {formatEstimate(cur.estimateLow, cur.estimateHigh, locale) ? (
                      <>
                        <dt>{t.live.estimate}</dt>
                        <dd>
                          <Amount>{formatEstimate(cur.estimateLow, cur.estimateHigh, locale)}</Amount>
                        </dd>
                      </>
                    ) : null}
                  </dl>
                  {cur.description ? <p>{cur.description}</p> : null}
                  {cur.conditionReport ? <p className="f-live__price-label">{cur.conditionReport}</p> : null}
                  <Link className={buttonClass({ variant: "outline", size: "sm" })} href={routes.lot(locale, houseSlug, auctionSlug, cur.lotNumber)} target="_blank">
                    {t.live.lotDetails}
                  </Link>
                </div>
              </div>
              <h3>{t.live.bidHistory}</h3>
              {cur.recentBids.length ? (
                <ul className="f-live__bids" data-testid="live-bid-history">
                  {cur.recentBids.map((b) => (
                    <li key={b.sequence}>
                      <Amount>{formatMoney(b.amount, locale)}</Amount>
                      <span>
                        {b.source ? t.live.source[b.source] : ""}
                        {b.automatic ? ` · ${t.live.automatic}` : ""}
                      </span>
                      <time dateTime={b.occurredAt}>{new Date(b.occurredAt).toLocaleTimeString(locale === "he" ? "he-IL" : "en-GB", { timeZone: room.auction.timezone })}</time>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>{t.live.noBidsYet}</p>
              )}
            </Panel>
          ) : null}

          <Panel title={t.live.upcoming}>
            <form action={routes.auction(locale, houseSlug, auctionSlug)} target="_blank" className="f-inline">
              <label className="f-visually-hidden" htmlFor="live-search">
                {t.live.searchLots}
              </label>
              <input id="live-search" name="q" className="f-input" placeholder={t.live.searchLots} />
              <Link className={buttonClass({ variant: "outline", size: "sm" })} href={routes.auction(locale, houseSlug, auctionSlug)} target="_blank">
                {t.live.fullCatalog}
              </Link>
            </form>
            <LotList items={room.upcoming} locale={locale} t={t} favs={favs} onFav={toggle} onView={setViewing} testId="live-upcoming" />
          </Panel>
          {room.recent.length ? (
            <Panel title={t.live.recent}>
              <LotList items={room.recent} locale={locale} t={t} favs={favs} onFav={toggle} onView={setViewing} testId="live-recent" />
            </Panel>
          ) : null}
        </div>

        <aside className="f-live__side" id="live-bidding" aria-label={t.live.currentLot}>
          <Panel title={cur ? `${t.live.lot} ${cur.lotNumber}` : t.live.currentLot}>
            <PriceBlock room={room} locale={locale} t={t} />
          </Panel>
          {cur && !preview ? <BidPanel key={cur.lotNumber} locale={locale} houseSlug={houseSlug} auctionSlug={auctionSlug} lotNumber={cur.lotNumber} initial={cur.bidding} signedIn={signedIn} /> : null}
        </aside>
      </div>

      {cur ? (
        <div className="f-live__compactbar" aria-hidden="false">
          <span>
            <bdi>{cur.lotNumber}</bdi> · {cur.bidding.currentPrice ? <Amount>{formatMoney(cur.bidding.currentPrice, locale)}</Amount> : t.live.noBidsYet}
          </span>
          <a className={buttonClass({ size: "sm" })} href="#live-bidding">
            {cur.bidding.nextMinimumBid ? <Amount>{formatMoney(cur.bidding.nextMinimumBid, locale)}</Amount> : t.live.nextBid}
          </a>
        </div>
      ) : null}

      <div className="f-live__toasts" aria-live="polite">
        {toasts.map((x) => (
          <div key={x.id} className="f-live__toast" role="status">
            {x.text}
          </div>
        ))}
      </div>
    </div>
  );
}
