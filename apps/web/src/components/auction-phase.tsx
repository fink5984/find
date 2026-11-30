/**
 * Auction state presentation (Phase 04.6). The phase comes from the API (publication + engine
 * state); the browser never decides that a sale has ended from its date.
 */
import Link from "next/link";
import type { AuctionDetailDto, AuctionPhase } from "@find/contracts";
import { buttonClass } from "@find/ui";
import type { Dictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { formatDateTime } from "@/i18n/format";
import { routes } from "@/lib/routes";
import { Countdown } from "./Countdown";
import { ReminderButton } from "./account/ReminderButton";

/** Fallback for APIs without `phase`: map the legacy public status. */
export function phaseOf(a: { phase?: AuctionPhase; status: string; isHistorical?: boolean }): AuctionPhase {
  if (a.phase) return a.phase;
  if (a.isHistorical) return "HISTORICAL";
  switch (a.status) {
    case "PRE_BIDDING":
      return "PRE_BIDDING";
    case "OPEN":
      return "LIVE";
    case "PAUSED":
      return "PAUSED";
    case "CLOSED":
      return "ENDED";
    case "CANCELLED":
      return "CANCELLED";
    default:
      return "UPCOMING";
  }
}

export const isFinished = (p: AuctionPhase) => p === "ENDED" || p === "HISTORICAL" || p === "CANCELLED";

export function AuctionPhaseBanner({ auction, locale, t, signedIn, currentLot }: { auction: AuctionDetailDto; locale: Locale; t: Dictionary; signedIn: boolean; currentLot?: string | null }) {
  const phase = phaseOf(auction);
  const A = t.cat.auction;
  const cls = { UPCOMING: "", PRE_BIDDING: "", LIVE: "f-phase--live", PAUSED: "f-phase--live", ENDED: "f-phase--ended", CANCELLED: "f-phase--cancelled", HISTORICAL: "f-phase--historical" }[phase];
  const liveRoom = auction.format === "LIVE" && (phase === "LIVE" || phase === "PAUSED") ? routes.liveRoom(locale, auction.house.slug, auction.slug) : null;
  return (
    <section className={`f-phase ${cls}`} data-testid="auction-phase" data-phase={phase} aria-live="polite">
      <div className="f-phase__text">
        {phase === "LIVE" ? (
          <span className="f-live-dot" data-testid="live-indicator">
            {A.liveNow}
          </span>
        ) : null}
        <strong>{t.cat.phase[phase]}</strong>
        {phase === "UPCOMING" ? (
          <span>
            {formatDateTime(auction.startsAt, auction.timezone, locale)} · {A.timezone(auction.timezone)}
          </span>
        ) : null}
        {phase === "UPCOMING" ? <Countdown to={auction.startsAt} labels={{ startsIn: A.startsIn, awaiting: A.awaitingStart, days: A.days, hours: A.hours, minutes: A.minutes }} /> : null}
        {phase === "PRE_BIDDING" ? <span>{A.preBidding}</span> : null}
        {phase === "PAUSED" ? <span>{A.paused}</span> : null}
        {phase === "LIVE" && currentLot ? <span>{A.currentLot(currentLot)}</span> : null}
        {phase === "ENDED" ? <span>{A.endedBody}</span> : null}
        {phase === "HISTORICAL" ? <span>{A.historicalBody}</span> : null}
        {phase === "CANCELLED" ? <span>{A.cancelledBody}</span> : null}
      </div>
      <div className="f-phase__actions">
        {liveRoom ? (
          <Link className={buttonClass()} href={liveRoom} data-testid="enter-live-room">
            {A.enterLive}
          </Link>
        ) : null}
        {phase === "UPCOMING" || phase === "PRE_BIDDING" ? <ReminderButton locale={locale} houseSlug={auction.house.slug} auctionSlug={auction.slug} signedIn={signedIn} /> : null}
      </div>
    </section>
  );
}
