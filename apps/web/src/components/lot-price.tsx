/**
 * THE display rules for a lot's price and result (Phase 04.6), used by every surface that shows a
 * lot: catalogue cards, lot page, home page, search, favourites, account pages.
 *
 *  - result SOLD with a price   → "Sold" + hammer price (or "incl. buyer's premium" when the
 *                                  source says so); opening/estimate only as muted history
 *  - result SOLD without price  → "Sold — price not published" (never the opening price)
 *  - UNSOLD / WITHDRAWN / UNKNOWN → that status; opening/estimate muted
 *  - bidding phase with a bid   → current accepted bid
 *  - otherwise                  → opening price (+ "no bids yet" while bidding is open)
 * Everything comes from the API (authoritative); nothing is inferred in the browser.
 */
import type { AuctionPhase, LotResultDto, LotSummaryDto, MoneyDto } from "@find/contracts";
import { Amount, SaleResult, type ResultTone } from "@find/ui";
import type { Dictionary } from "@/i18n";
import type { Locale } from "@/i18n/config";
import { formatEstimate, formatMoney } from "@/i18n/format";

const TONE: Record<LotResultDto["state"], ResultTone> = { SOLD: "sold", UNSOLD: "unsold", WITHDRAWN: "withdrawn", UNKNOWN: "unknown" };
const BIDDING: ReadonlySet<AuctionPhase> = new Set(["PRE_BIDDING", "LIVE", "PAUSED"]);

export interface LotPriceInput {
  status: LotSummaryDto["status"];
  startingPrice: MoneyDto;
  estimateLow: MoneyDto | null;
  estimateHigh: MoneyDto | null;
  soldPrice?: MoneyDto | null;
  result?: LotResultDto | null;
  currentBid?: MoneyDto | null;
  bidCount?: number | null;
  auction: { phase?: AuctionPhase; status: string };
}

/** Result of a lot, with a fallback for APIs that predate `result`. */
export function resultOf(lot: LotPriceInput): LotResultDto | null {
  if (lot.result !== undefined) return lot.result;
  if (lot.status === "SOLD") return { state: "SOLD", price: lot.soldPrice ?? null, priceBasis: lot.soldPrice ? "HAMMER" : null };
  if (lot.status === "UNSOLD") return { state: "UNSOLD", price: null, priceBasis: null };
  if (lot.status === "WITHDRAWN" || lot.status === "CANCELLED") return { state: "WITHDRAWN", price: null, priceBasis: null };
  return null;
}

function history(lot: LotPriceInput, locale: Locale, t: Dictionary) {
  const est = formatEstimate(lot.estimateLow, lot.estimateHigh, locale);
  return (
    <>
      {t.cat.price.opening}: <Amount>{formatMoney(lot.startingPrice, locale)}</Amount>
      {est ? (
        <>
          {" · "}
          {t.cat.price.estimate}: <Amount>{est}</Amount>
        </>
      ) : null}
    </>
  );
}

/** Card / list price area. `size="lg"` on the lot page. */
export function LotPrice({ lot, locale, t, size = "md" }: { lot: LotPriceInput; locale: Locale; t: Dictionary; size?: "md" | "lg" }) {
  const r = resultOf(lot);
  if (r) {
    const tone = TONE[r.state];
    if (r.state === "SOLD") {
      if (!r.price) return <SaleResult tone={tone} size={size} label={t.cat.result.soldNoPrice} secondary={history(lot, locale, t)} />;
      const amountLabel = r.priceBasis === "HAMMER_PLUS_PREMIUM" ? `${t.cat.result.finalPrice} (${t.cat.result.inclPremium})` : t.cat.result.hammer;
      return <SaleResult tone={tone} size={size} label={t.cat.result.SOLD} amountLabel={amountLabel} amount={<Amount>{formatMoney(r.price, locale)}</Amount>} secondary={history(lot, locale, t)} />;
    }
    return <SaleResult tone={tone} size={size} label={t.cat.result[r.state]} secondary={history(lot, locale, t)} />;
  }
  const est = formatEstimate(lot.estimateLow, lot.estimateHigh, locale);
  const phase = lot.auction.phase;
  if (lot.currentBid) {
    return (
      <div className="f-price-line" data-price="current">
        <div>
          <small className="f-price__label">{t.cat.price.current}</small>
          <strong className="f-price__amount">
            <Amount>{formatMoney(lot.currentBid, locale)}</Amount>
          </strong>
          <small className="f-price__note">
            {lot.bidCount ? t.cat.price.bids(lot.bidCount) : null}
            {est ? (
              <>
                {lot.bidCount ? " · " : null}
                {t.cat.price.estimate}: <Amount>{est}</Amount>
              </>
            ) : null}
          </small>
        </div>
      </div>
    );
  }
  return (
    <div className="f-price-line" data-price="opening">
      <div>
        <small className="f-price__label">{t.cat.price.opening}</small>
        <strong className="f-price__amount">
          <Amount>{formatMoney(lot.startingPrice, locale)}</Amount>
        </strong>
        <small className="f-price__note">
          {phase && BIDDING.has(phase) ? t.cat.price.noBids : null}
          {est ? (
            <>
              {phase && BIDDING.has(phase) ? " · " : null}
              {t.cat.price.estimate}: <Amount>{est}</Amount>
            </>
          ) : null}
        </small>
      </div>
    </div>
  );
}
