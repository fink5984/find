# Auction and lot state machines (package 03)

Publication state and execution state are separate:
- **Publication** (`auction.publication_status`: DRAFT / SCHEDULED / PUBLISHED / CANCELLED / ARCHIVED, plus `lot.publication_status`) belongs to the manage module.
- **Execution** belongs to the engine. It lives in `auction.run_state` and `lot.status`, the single sources of truth, and changes only through engine commands while holding the engine's locks. The definitions are in `domain/state-machine.ts`.

## Auction execution (`auction.run_state`)

| State | Meaning | Requested name |
|---|---|---|
| `UPCOMING` | Not started | Pending |
| `PRE_BIDDING` | Advance (absentee) bidding open | Pre-bidding |
| `OPEN` | Sale running | Running |
| `PAUSED` | Sale paused; every bid is `AUCTION_PAUSED` | Paused |
| `CLOSED` | Completed | Completed |
| `CANCELLED` | Cancelled by the house | Cancelled |

| Command | From | To | Permission | Lot effects |
|---|---|---|---|---|
| `ENABLE_PRE_BIDDING` | UPCOMING | PRE_BIDDING | auction.operate | QUEUED lots → PRE_BIDDING (`LotPreBiddingOpened`) |
| `START` | UPCOMING, PRE_BIDDING | OPEN | auction.operate | none (lots are opened individually) |
| `PAUSE` | OPEN | PAUSED | auction.operate | none (lot states kept) |
| `RESUME` | PAUSED | OPEN | auction.operate | none |
| `COMPLETE` | OPEN, PAUSED | CLOSED | auction.operate | Refused while a lot is OPEN/PAUSED/CLOSING. QUEUED/PRE_BIDDING lots → UNSOLD (`notOffered`). |
| `CANCEL` | UPCOMING, PRE_BIDDING, OPEN, PAUSED | CANCELLED | **auction.correct** | Every non-final lot → CANCELLED; instructions CLOSED. Awards already made remain. |

**Rules for auction commands:**
- Every auction command takes the **exclusive** auction lock, so it is ordered with every in-flight lot or bid command.
- ENABLE_PRE_BIDDING and START need a PUBLISHED auction (sandbox auctions excepted).
- Historical auctions are refused.
- The engine is initialised lazily (rules v1, execution row) by the first of these commands.

## Lot execution (`lot.status`)

| State | Meaning | Requested name |
|---|---|---|
| `QUEUED` | Not offered yet | Pending |
| `PRE_BIDDING` | Advance bids accepted | Pre-bidding |
| `OPEN` | Bids accepted | Open |
| `PAUSED` | Lot paused | Paused |
| `CLOSING` | "Fair warning": bids are still accepted, close imminent | Closing |
| `SOLD` | Final; award created | Sold |
| `UNSOLD` | Final; outcome `UNSOLD` (passed / no bid) or `RESERVE_NOT_MET` | Unsold / Reserve not met |
| `WITHDRAWN` | Final | Withdrawn |
| `CANCELLED` | Final | Cancelled |

| Command | From | To | Auction must be | Permission |
|---|---|---|---|---|
| `OPEN` | QUEUED, PRE_BIDDING | OPEN (advance instructions resolved once) | OPEN | auction.operate |
| `PAUSE` | OPEN, CLOSING | PAUSED | OPEN, PAUSED | auction.operate |
| `RESUME` | PAUSED, CLOSING | OPEN | OPEN | auction.operate |
| `BEGIN_CLOSING` | OPEN | CLOSING | OPEN | auction.operate |
| `CLOSE` | OPEN, PAUSED, CLOSING | SOLD, or UNSOLD (UNSOLD / RESERVE_NOT_MET) | OPEN, PAUSED | auction.operate (+ auction.correct to sell below reserve) |
| `PASS` | OPEN, PAUSED, CLOSING | UNSOLD | OPEN, PAUSED | auction.operate |
| `WITHDRAW` | QUEUED, PRE_BIDDING, OPEN, PAUSED, CLOSING | WITHDRAWN | UPCOMING, PRE_BIDDING, OPEN, PAUSED | auction.operate |
| `CANCEL` | same as WITHDRAW | CANCELLED | same | **auction.correct** |
| `REOPEN` | UNSOLD (`reopenPolicy = UNSOLD_ONLY`) | OPEN | OPEN | **auction.correct** |

**Additional rules:**
- **Invalid transitions** return `409 INVALID_STATE_TRANSITION` with an issue such as `LOT_SOLD_REOPEN` or `AUCTION_PAUSED_LOT_OPEN`. They are recorded against their idempotency key.
- **One open lot in a LIVE sale.** `OPEN` and `REOPEN` take the exclusive auction lock and refuse while another lot is OPEN/PAUSED/CLOSING (`LIVE_SALE_HAS_OPEN_LOT`). TIMED sales may run lots in parallel.
- **A SOLD lot is never reopened by the engine.** Undoing a sale is the explicit `VOID_AWARD` correction, after which the lot is UNSOLD and *may* be reopened by an authorised user.
- **No bid after closure.** Closing and bidding take the same lot lock; the committed order decides. A bid that waited behind CLOSE re-reads the lot in a new statement and gets `LOT_CLOSED` (see CONCURRENCY_STRATEGY.md §3). Tested with 60 concurrent bidders and a CLOSE mid-stream.
- **Instructions on closure:** CLOSE (SOLD) marks the winner's instruction WON and others LOST. PASS/WITHDRAW/CANCEL/RESERVE_NOT_MET mark them CLOSED.
- **Catalogue edits:** lot status changes through the catalogue editor are refused once the engine runs (`USE_AUCTION_ENGINE`). Starting price and reserve freeze after the first bid or instruction (`PRICING_LOCKED_AFTER_BIDDING_STARTED`). Publication CANCELLED of a running sale is refused (`USE_AUCTION_ENGINE_CANCEL`).

## Bid acceptance by state (`biddingPhase`)

| Lot \ Auction | UPCOMING | PRE_BIDDING | OPEN | PAUSED | CLOSED / CANCELLED |
|---|---|---|---|---|---|
| QUEUED | AUCTION_NOT_OPEN | LOT_NOT_OPEN | LOT_NOT_OPEN | AUCTION_PAUSED | AUCTION_NOT_OPEN |
| PRE_BIDDING | AUCTION_NOT_OPEN | advance ✓ | advance ✓ | AUCTION_PAUSED | AUCTION_NOT_OPEN |
| OPEN / CLOSING | — | AUCTION_NOT_OPEN | live ✓ | AUCTION_PAUSED | AUCTION_NOT_OPEN |
| PAUSED | — | — | LOT_NOT_OPEN | AUCTION_PAUSED | — |
| SOLD / UNSOLD / WITHDRAWN / CANCELLED | LOT_CLOSED | LOT_CLOSED | LOT_CLOSED | LOT_CLOSED | LOT_CLOSED |

## Administrative corrections

Accepted bids and events are never edited or deleted; triggers refuse it. A correction:
- is a new command (idempotent, permission `auction.correct`);
- writes an `administrative_correction` row with actor, reason (≥ 5 characters), previous and corrected state, and financial impact;
- appends an `AdministrativeCorrectionRecorded` event: public with the sanitised lot view, private with details;
- recomputes the lot deterministically.

| Correction | When | Effect | Financial impact |
|---|---|---|---|
| `VOID_BID` (by public sequence) | Lot not final | The bid is marked void. Price and leader come from the remaining valid bids. Instructions exhausted at or after the voided bid compete again. Affected bidders' limits are re-checked. | NONE |
| `VOID_AWARD` | Lot SOLD | The award is VOIDED and the lot UNSOLD (never reopened automatically) | `SETTLEMENT_REVIEW_REQUIRED`: no invoice or payment exists in package 03; package 06 must review |
| `RESERVE_OVERRIDE` | CLOSE below reserve | Recorded automatically when an authorised override sells | NONE |

Not supported in package 03: changing the amount of a bid, transferring a bid to another bidder, editing events, or any correction that would change an issued financial obligation.
