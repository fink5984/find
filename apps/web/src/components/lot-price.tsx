/**
 * THE display rules for a lot's price and result, used by every surface that shows a lot:
 * catalogue cards, list view, lot page, home page, search, favourites, account pages.
 *
 *  - result SOLD with a price   → "Sold" + final price (+ "hammer price" / "incl. buyer's premium"
 *                                  when the source says which)
 *  - result SOLD without price  → "Sold" + "price not published" (never the opening price)
 *  - UNSOLD / WITHDRAWN / UNKNOWN → that status only
 *  - bidding phase with a bid   → current accepted bid (+ bid count)
 *  - otherwise                  → opening price (+ "no bids yet" while bidding is open)
 *
 * Phase 04.7: results are typography, not coloured boxes, and finished lots no longer repeat the
 * opening price and estimate on every card — that history is shown on the lot page only
 * (LotHistory). Everything comes from the API (authoritative); nothing is inferred in the browser.
 */
import type { AuctionPhase, LotResultDto, LotSummaryDto, MoneyDto } from "@find/contracts";
import { Amount, PriceLine, SaleResult, type PriceVariant, type ResultTone } from "@find/ui";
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

/** Label of the price basis of a sold lot; null when the source does not say. */
export function priceBasisLabel(r: LotResultDto, t: Dictionary): string | null {
  if (r.priceBasis === "HAMMER_PLUS_PREMIUM") return t.cat.result.inclPremium;
  if (r.priceBasis === "HAMMER") return t.cat.result.hammer;
  return null;
}

export function LotPrice({ lot, locale, t, variant = "card" }: { lot: LotPriceInput; locale: Locale; t: Dictionary; variant?: PriceVariant }) {
  const r = resultOf(lot);
  if (r) {
    const tone = TONE[r.state];
    if (r.state === "SOLD") {
      if (!r.price) return <SaleResult variant={variant} tone={tone} label={t.cat.result.SOLD} note={t.cat.result.priceNotPublished} />;
      return <SaleResult variant={variant} tone={tone} label={t.cat.result.SOLD} amount={<Amount>{formatMoney(r.price, locale)}</Amount>} basis={priceBasisLabel(r, t)} />;
    }
    return <SaleResult variant={variant} tone={tone} label={t.cat.result[r.state]} />;
  }
  const est = formatEstimate(lot.estimateLow, lot.estimateHigh, locale);
  const estimate = est ? (
    <>
      {t.cat.price.estimate} <Amount>{est}</Amount>
    </>
  ) : null;
  const phase = lot.auction.phase;
  if (lot.currentBid) {
    return (
      <PriceLine
        variant={variant}
        kind="current"
        label={t.cat.price.current}
        amount={<Amount>{formatMoney(lot.currentBid, locale)}</Amount>}
        note={
          <>
            {lot.bidCount ? t.cat.price.bids(lot.bidCount) : null}
            {lot.bidCount && estimate ? " · " : null}
            {estimate}
          </>
        }
      />
    );
  }
  const noBids = phase && BIDDING.has(phase) ? t.cat.price.noBids : null;
  return (
    <PriceLine
      variant={variant}
      kind="opening"
      label={t.cat.price.opening}
      amount={<Amount>{formatMoney(lot.startingPrice, locale)}</Amount>}
      note={
        noBids || estimate ? (
          <>
            {noBids}
            {noBids && estimate ? " · " : null}
            {estimate}
          </>
        ) : null
      }
    />
  );
}

/**
 * Secondary historical facts of a finished lot (lot page only): opening price and estimate.
 * Returns dt/dd pairs for a facts list; nothing for lots that have not finished.
 */
export function LotHistory({ lot, locale, t }: { lot: LotPriceInput; locale: Locale; t: Dictionary }) {
  if (!resultOf(lot)) return null;
  const est = formatEstimate(lot.estimateLow, lot.estimateHigh, locale);
  return (
    <>
      <dt>{t.cat.price.opening}</dt>
      <dd>
        <Amount>{formatMoney(lot.startingPrice, locale)}</Amount>
      </dd>
      {est ? (
        <>
          <dt>{t.cat.price.estimate}</dt>
          <dd>
            <Amount>{est}</Amount>
          </dd>
        </>
      ) : null}
    </>
  );
}
