/**
 * Auction state presentation. The phase comes from the API (publication + engine state); the
 * browser never decides that a sale has ended from its date.
 *
 * Phase 04.7: a quiet status line between hairlines rather than a coloured box. Only a live sale
 * gets emphasis (live indicator and the "enter the room" action).
 */
import Link from "next/link";
import type { AuctionDetailDto, AuctionPhase } from "@find/contracts";
import { buttonClass } from "@find/ui";
import type { Dictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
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
  const liveRoom = auction.format === "LIVE" && (phase === "LIVE" || phase === "PAUSED") ? routes.liveRoom(locale, auction.house.slug, auction.slug) : null;
  const detail =
    phase === "PRE_BIDDING"
      ? A.preBidding
      : phase === "PAUSED"
        ? A.paused
        : phase === "LIVE" && currentLot
          ? A.currentLot(currentLot)
          : phase === "ENDED"
            ? A.endedBody
            : phase === "HISTORICAL"
              ? A.historicalBody
              : phase === "CANCELLED"
                ? A.cancelledBody
                : null;
  return (
    <section className={`f-phase f-phase--${phase.toLowerCase()}`} data-testid="auction-phase" data-phase={phase} aria-live="polite">
      <p className="f-phase__text">
        {phase === "LIVE" ? (
          <span className="f-live-dot" data-testid="live-indicator">
            {A.liveNow}
          </span>
        ) : (
          <span className="f-phase__dot" aria-hidden="true" />
        )}
        <strong>{t.cat.phase[phase]}</strong>
        {phase === "UPCOMING" ? (
          <>
            <span className="f-phase__sep" aria-hidden="true">
              ·
            </span>
            <Countdown to={auction.startsAt} locale={locale} />
          </>
        ) : null}
        {detail ? <span className="f-phase__detail">{detail}</span> : null}
      </p>
      {liveRoom || phase === "UPCOMING" || phase === "PRE_BIDDING" ? (
        <div className="f-phase__actions">
          {liveRoom ? (
            <Link className={buttonClass()} href={liveRoom} data-testid="enter-live-room">
              {A.enterLive}
            </Link>
          ) : null}
          {phase === "UPCOMING" || phase === "PRE_BIDDING" ? <ReminderButton locale={locale} houseSlug={auction.house.slug} auctionSlug={auction.slug} signedIn={signedIn} /> : null}
        </div>
      ) : null}
    </section>
  );
}
