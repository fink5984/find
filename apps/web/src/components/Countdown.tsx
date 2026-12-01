"use client";

import { useEffect, useState } from "react";
import { getDictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";

/**
 * Time left until a scheduled start (display only — the sale opens when the auction house starts
 * it, never because this counter reached zero).
 */
export function Countdown({ to, locale }: { to: string; locale: Locale }) {
  // Dictionaries hold functions, which cannot cross the server/client boundary: load them here.
  const A = getDictionary(locale).cat.auction;
  const labels = { startsIn: A.startsIn, awaiting: A.awaitingStart, days: A.days, hours: A.hours, minutes: A.minutes };
  const target = new Date(to).getTime();
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    // First tick deferred: the server render shows nothing (no clock mismatch on hydration).
    const first = window.setTimeout(() => setNow(Date.now()), 0);
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, []);
  if (now === null) return null;
  const left = target - now;
  if (left <= 0) return <span data-testid="countdown">{labels.awaiting}</span>;
  const mins = Math.floor(left / 60_000);
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  return (
    <span className="f-countdown" data-testid="countdown">
      {labels.startsIn} {d ? labels.days(d) : null} {d || h ? labels.hours(h) : null} {labels.minutes(m)}
    </span>
  );
}
