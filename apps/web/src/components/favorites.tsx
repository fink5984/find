"use client";

/**
 * Favourites (Phase 04.6), one store for every surface (catalogue cards, lot page, live room,
 * account). Signed-in users: the account (database) is the source of truth, synchronised across
 * devices. Guests: device-local storage; on the first signed-in page load the local favourites are
 * merged into the account (no duplicates, unavailable lots dropped) and the local copy is cleared.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { lotKey, type FavoriteMergeResultDto, type LotRefInput } from "@find/contracts";
import { Icon } from "@find/ui";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { api } from "@/lib/client-api";

const LOCAL_KEY = "find:favorites:v1";
/** Earlier live-room favourites (Phase 04), merged once into the shared store. */
const LEGACY_KEYS = ["find:live:favorites"];

interface FavoritesState {
  signedIn: boolean;
  ready: boolean;
  keys: ReadonlySet<string>;
  toggle: (ref: LotRefInput) => Promise<boolean>;
  notice: string | null;
}

const Ctx = createContext<FavoritesState | null>(null);

function readLocal(): string[] {
  try {
    const raw = window.localStorage.getItem(LOCAL_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter((k): k is string => typeof k === "string" && k.split("/").length === 3).slice(0, 500) : [];
  } catch {
    return [];
  }
}

function writeLocal(keys: Iterable<string>): void {
  try {
    window.localStorage.setItem(LOCAL_KEY, JSON.stringify([...keys]));
  } catch {
    /* storage full or disabled: favourites stay in memory for this page */
  }
}

function refOf(key: string): LotRefInput {
  const [houseSlug = "", auctionSlug = "", lotNumber = ""] = key.split("/");
  return { houseSlug, auctionSlug, lotNumber };
}

export function FavoritesProvider({ signedIn, locale, children }: { signedIn: boolean; locale: Locale; children: ReactNode }) {
  const [keys, setKeys] = useState<ReadonlySet<string>>(new Set());
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const t = getDictionary(locale);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const local = readLocal();
      if (!signedIn) {
        if (!cancelled) {
          setKeys(new Set(local));
          setReady(true);
        }
        return;
      }
      try {
        if (local.length) {
          const r = await api.post<FavoriteMergeResultDto>("/api/v1/me/favorites/merge", { items: local.map(refOf) });
          window.localStorage.removeItem(LOCAL_KEY);
          for (const k of LEGACY_KEYS) window.localStorage.removeItem(k);
          if (!cancelled) {
            setKeys(new Set(r.keys));
            if (r.added) setNotice(t.me.favorites.merged(r.added));
          }
        } else {
          const r = await api.get<{ keys: string[] }>("/api/v1/me/favorites/keys");
          if (!cancelled) setKeys(new Set(r.keys));
        }
      } catch {
        /* the hearts stay unfilled; toggling reports the error */
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [signedIn, t]);

  const toggle = useCallback(
    async (ref: LotRefInput): Promise<boolean> => {
      const key = lotKey(ref);
      const on = !keys.has(key);
      if (!signedIn) {
        const next = new Set(keys);
        if (on) next.add(key);
        else next.delete(key);
        writeLocal(next);
        setKeys(next);
        return on;
      }
      // Server first: the heart reflects what the account actually stores.
      if (on) await api.post("/api/v1/me/favorites", { ...ref });
      else await api.post("/api/v1/me/favorites/remove", { ...ref });
      setKeys((prev) => {
        const next = new Set(prev);
        if (on) next.add(key);
        else next.delete(key);
        return next;
      });
      return on;
    },
    [keys, signedIn],
  );

  const value = useMemo(() => ({ signedIn, ready, keys, toggle, notice }), [signedIn, ready, keys, toggle, notice]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useFavorites(): FavoritesState | null {
  return useContext(Ctx);
}

/** Heart toggle. `inline` shows the text label too (lot page). */
export function FavoriteButton({ lot, locale, inline = false }: { lot: LotRefInput; locale: Locale; inline?: boolean }) {
  const fav = useFavorites();
  const t = getDictionary(locale).me.favorites;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (!fav) return null;
  const on = fav.keys.has(lotKey(lot));
  const label = on ? t.remove : t.add;
  return (
    <button
      type="button"
      className={inline ? "f-fav f-fav--inline" : "f-fav"}
      aria-pressed={on}
      aria-busy={busy}
      aria-label={inline ? undefined : label}
      title={error ? t.error : label}
      disabled={!fav.ready || busy}
      data-testid="favorite-toggle"
      onClick={async () => {
        setBusy(true);
        setError(false);
        try {
          await fav.toggle(lot);
        } catch {
          setError(true);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Icon name="heart" size={18} />
      {inline ? <span>{on ? t.added : t.add}</span> : null}
      <span className="f-visually-hidden" role="status">
        {error ? t.error : ""}
      </span>
    </button>
  );
}

/** One-time notice after guest favourites were merged into the account. */
export function FavoritesNotice() {
  const fav = useFavorites();
  if (!fav?.notice) return null;
  return (
    <div className="f-notice f-notice--success" role="status" style={{ marginBlock: 12 }}>
      {fav.notice}
    </div>
  );
}
