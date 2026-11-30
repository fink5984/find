# Routes and API map (package 01)

## Website (`apps/web`, Next.js App Router)

`/` redirects to `/he`. Every page exists under `/he` (RTL, default) and `/en` (LTR).

| Route | Page | Data (API) | Query params |
|---|---|---|---|
| `/{locale}` | Home: hero, category chips, featured lots, upcoming auctions | `GET /lots?when=upcoming`, `GET /auctions?when=upcoming`, `GET /categories` | — |
| `/{locale}/lots` | Lot search & filters (sidebar on desktop, chips on mobile) | `GET /lots`, `/categories`, `/houses` | `q`, `category`, `house`, `when` (`upcoming` default · `past` · `all`), `sort`, `page` |
| `/{locale}/auctions` | Auctions index | `GET /auctions`, `/houses` | `when` (`upcoming` · `past`), `house`, `sort`, `page` |
| `/{locale}/houses` | Auction-house directory | `GET /houses` | — |
| `/{locale}/houses/{houseSlug}` | House profile + its upcoming/past auctions | `GET /houses/{slug}`, `GET /auctions?house=` | — |
| `/{locale}/houses/{houseSlug}/auctions/{auctionSlug}` | Auction catalogue | `GET /houses/{h}/auctions/{a}`, `…/lots` | `sort`, `page` |
| `/{locale}/houses/{houseSlug}/auctions/{auctionSlug}/lots/{lotNumber}` | Lot page: gallery + enlarge dialog, starting price, estimate, disabled bid button, prev/next | `GET /houses/{h}/auctions/{a}/lots/{n}` | — |

How unknown and invalid requests behave:
- **Unknown, draft or mismatched resources:** HTTP **404** with a localised not-found page.
- **Malformed percent-encoding:** HTTP 400 (`src/proxy.ts`).
- **Same-origin proxy:** `/api/v1/*` and `/api/docs*` on the web origin are rewritten to the API.

## Public API (`apps/api`, prefix `/api/v1`)

OpenAPI: `GET /api/docs` (UI), `GET /api/docs/openapi.json`. Static copy: [`docs/api/openapi.json`](api/openapi.json).

| Method & path | Description | Query | Errors |
|---|---|---|---|
| `GET /houses` | Public houses, A–Z | `page`, `pageSize`, `sort=name` | 400 |
| `GET /houses/{houseSlug}` | House detail | — | 404 |
| `GET /auctions` | Public auctions | `house`, `when=upcoming\|past\|all` (default `upcoming`), `sort=starts_soon\|starts_latest\|title`, `page`, `pageSize` | 400 |
| `GET /houses/{houseSlug}/auctions/{auctionSlug}` | Auction detail (slug unique per house) | — | 404 |
| `GET /houses/{houseSlug}/auctions/{auctionSlug}/lots` | Lots of one auction | `sort=catalog\|price_asc\|price_desc\|newest`, `page`, `pageSize` | 400, 404 |
| `GET /lots` | Search/filter lots | `q` (≤100), `category`, `house`, `when` (default `all`), `sort`, `page`, `pageSize` | 400 |
| `GET /houses/{houseSlug}/auctions/{auctionSlug}/lots/{lotNumber}` | Lot detail with all images and prev/next lot numbers. Case-insensitive lot number | — | 404 |
| `GET /categories` | Taxonomy with public lot counts | — | — |
| `GET /health` | Liveness | — | — |
| `GET /health/ready` | Readiness (DB) | — | 503 |

Bounds:
- `page` 1–500 (default 1); `pageSize` 1–60 (default 24).
- Unknown query parameters return 400.

Response shapes are defined in [`packages/contracts/src/index.ts`](../packages/contracts/src/index.ts):
- **Money:** `{ amountMinor: string, currency }`.
- **Pages:** `{ items, page, pageSize, total, totalPages }`.
- **Errors:** `{ error: { code, message, details?, requestId? } }`.

## Package 03 — bidding endpoints

Public snapshots, history, events and streams; bidder commands (bids, maximum bids, cancellation, status, recovery lookup); staff rules, engine commands, corrections, events and streams; platform engine health. The full contract is in [BIDDING_API.md](BIDDING_API.md).

The lot page (`/{locale}/houses/{h}/auctions/{a}/lots/{n}`) shows the live bid panel when the house has initialised bidding for the sale. Otherwise, and always for imported historical sales, it keeps the static starting-price or result box.
