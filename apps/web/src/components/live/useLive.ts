"use client";

import { useFavorites as useSharedFavorites } from "@/components/favorites";
/**
 * Shared live-state hooks. The server snapshot is authoritative; the stream only accelerates it:
 * engine events are applied in order to the current lot, anything else (gap, session event,
 * reconnect) reloads the snapshot. Nothing financial is ever computed in the browser.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { LiveRoomDto, PublicAuctionEventDto, StaffLiveSessionDto } from "@find/contracts";
import { openEventStream, type StreamStatus } from "@/lib/event-stream";
import { applyEngineEvent, classifyLiveEvent, liveClientId, newerRoom } from "@/lib/live-sync";

export interface LiveSignal {
  kind: "engine" | "live";
  type: string;
  lotNumber: string | null;
  payload: Record<string, unknown>;
}

export function useLiveRoom(opts: { snapshotUrl: string; streamUrl: string; headers?: Record<string, string>; initial: LiveRoomDto | null; onSignal?: (s: LiveSignal) => void }) {
  const [room, setRoom] = useState<LiveRoomDto | null>(opts.initial);
  const roomRef = useRef<LiveRoomDto | null>(opts.initial);
  const [conn, setConn] = useState<StreamStatus>("connecting");
  const [error, setError] = useState<number | null>(null);
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const signal = useRef(opts.onSignal);
  // Keep the latest callback without re-subscribing the stream (ref written in an effect, not during render).
  useEffect(() => {
    signal.current = opts.onSignal;
  });
  const headersKey = JSON.stringify(opts.headers ?? {});

  const set = useCallback((next: LiveRoomDto) => {
    const merged = newerRoom(roomRef.current, next);
    roomRef.current = merged;
    setRoom(merged);
  }, []);

  const reload = useCallback(async () => {
    try {
      const res = await fetch(opts.snapshotUrl, { cache: "no-store", credentials: "same-origin", headers: JSON.parse(headersKey) as Record<string, string> });
      if (!res.ok) {
        setError(res.status);
        return;
      }
      setError(null);
      set((await res.json()) as LiveRoomDto);
    } catch {
      setError(0);
    }
  }, [opts.snapshotUrl, headersKey, set]);

  const scheduleReload = useCallback(() => {
    if (reloadTimer.current) return;
    reloadTimer.current = setTimeout(() => {
      reloadTimer.current = null;
      void reload();
    }, 80);
  }, [reload]);

  useEffect(() => {
    if (!roomRef.current) void reload();
    const stop = openEventStream(opts.streamUrl, {
      headers: JSON.parse(headersKey) as Record<string, string>,
      onStatus: setConn,
      onReconnected: () => void reload(),
      onMessage: (m) => {
        if (m.type === "auction-event") {
          const e = m.data as PublicAuctionEventDto;
          signal.current?.({ kind: "engine", type: e.type, lotNumber: e.lotNumber, payload: e.payload });
          const cur = roomRef.current;
          if (!cur) return scheduleReload();
          const r = applyEngineEvent(cur, e);
          if (r.kind === "apply") set(r.room);
          else if (r.kind === "reload") scheduleReload();
        } else if (m.type === "live-event") {
          const e = m.data as { sequence: number; type: string; payload: Record<string, unknown> };
          signal.current?.({ kind: "live", type: e.type, lotNumber: (e.payload.lotNumber as string | undefined) ?? null, payload: e.payload });
          if (classifyLiveEvent(roomRef.current?.sequence ?? 0, e.sequence) === "reload") scheduleReload();
        }
      },
    });
    // Safety net: a periodic authoritative refresh while the tab is open.
    const poll = setInterval(() => void reload(), 30_000);
    return () => {
      stop();
      clearInterval(poll);
      if (reloadTimer.current) clearTimeout(reloadTimer.current);
    };
  }, [opts.streamUrl, headersKey, reload, scheduleReload, set]);

  return { room, conn, error, reload };
}

/** Staff snapshot: reloaded (coalesced) on every staff event; lease renewed while held. */
export function useStaffLive(base: string) {
  const [clientId] = useState(() => (typeof window === "undefined" ? "ssr-client-0" : liveClientId(window.sessionStorage)));
  const [data, setData] = useState<StaffLiveSessionDto | null>(null);
  const [conn, setConn] = useState<StreamStatus>("connecting");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const stamp = Date.now();
    latest.current = stamp;
    try {
      const res = await fetch(`${base}?clientId=${encodeURIComponent(clientId)}`, { cache: "no-store", credentials: "same-origin" });
      if (!res.ok) return;
      const body = (await res.json()) as StaffLiveSessionDto;
      if (latest.current === stamp) setData(body);
    } catch {
      /* the connection indicator shows the problem */
    }
  }, [base, clientId]);

  const schedule = useCallback(() => {
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      void reload();
    }, 100);
  }, [reload]);

  useEffect(() => {
    const first = setTimeout(() => void reload(), 0);
    const stop = openEventStream(`${base}/stream`, { onStatus: setConn, onReconnected: () => void reload(), onMessage: () => schedule() });
    const poll = setInterval(() => void reload(), 10_000);
    return () => {
      clearTimeout(first);
      stop();
      clearInterval(poll);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [base, reload, schedule]);

  // Renew the operator lease at a third of its TTL while this client holds it.
  const held = data?.lease.heldByYou ?? false;
  const ttl = data?.lease.ttlSeconds ?? 30;
  useEffect(() => {
    if (!held) return;
    const id = setInterval(() => {
      void fetch(`${base}/control`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "RENEW", clientId }) }).then((r) => (r.ok ? undefined : reload()));
    }, Math.max(2_000, (ttl * 1000) / 3));
    return () => clearInterval(id);
  }, [held, ttl, base, clientId, reload]);

  return { data, conn, reload, clientId };
}

/** Local favourites (this device only; no account data). */
/**
 * Favourites in the live room (Phase 04.6): the same account-backed store as the catalogue, so a
 * heart set here shows up on every device and in the catalogue. `key` is "house/auction".
 * Lists stored by the Phase 04 room on this device are migrated once.
 */
export function useFavorites(key: string) {
  const shared = useSharedFavorites();
  const [houseSlug = "", auctionSlug = ""] = key.split("/");
  const prefix = `${houseSlug}/${auctionSlug}/`;
  const favs = shared ? [...shared.keys].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)) : [];
  useEffect(() => {
    if (!shared?.ready) return;
    const legacyKey = `find:fav:${key}`;
    let legacy: string[] = [];
    try {
      legacy = JSON.parse(window.localStorage.getItem(legacyKey) ?? "[]") as string[];
    } catch {
      legacy = [];
    }
    if (!Array.isArray(legacy) || !legacy.length) return;
    window.localStorage.removeItem(legacyKey);
    void (async () => {
      for (const lotNumber of legacy) {
        if (typeof lotNumber === "string" && !shared.keys.has(prefix + lotNumber)) await shared.toggle({ houseSlug, auctionSlug, lotNumber }).catch(() => undefined);
      }
    })();
    // Run once when the shared store is ready.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shared?.ready]);
  const toggle = useCallback(
    (lotNumber: string) => {
      void shared?.toggle({ houseSlug, auctionSlug, lotNumber }).catch(() => undefined);
    },
    [shared, houseSlug, auctionSlug],
  );
  return { favs, toggle };
}

/** Optional notification tone (WebAudio), separate from the auctioneer's audio. */
export function useNotificationSound() {
  // Stored preference read on the client only (server snapshot: off).
  const stored = useSyncExternalStore(
    (cb) => {
      window.addEventListener("storage", cb);
      return () => window.removeEventListener("storage", cb);
    },
    () => window.localStorage.getItem("find:live-sounds") === "on",
    () => false,
  );
  const [override, setOverride] = useState<boolean | null>(null);
  const on = override ?? stored;
  const toggle = () => {
    window.localStorage.setItem("find:live-sounds", on ? "off" : "on");
    setOverride(!on);
  };
  const play = useCallback(() => {
    if (!on || typeof window === "undefined") return;
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.value = 0.05;
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.12);
      osc.onended = () => void ctx.close();
    } catch {
      /* ignore */
    }
  }, [on]);
  return { on, toggle, play };
}
