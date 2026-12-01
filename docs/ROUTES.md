# Routes and API map

`/` redirects to `/he`. Every page exists under `/he` (RTL, default) and `/en` (LTR).

Since Phase 04.6 the web app serves **two independent interfaces** that share only the API, the
database, the session and the design tokens:

- the **public site** — route group `app/[locale]/(site)`, public header, navigation, search, account menu and footer;
- the **management system** — `app/[locale]/management`, its own header, workspace switcher and side navigation; none of the public chrome.

See [MANAGEMENT_SEPARATION.md](MANAGEMENT_SEPARATION.md).

## Public site

| Route | Page | Query params |
|---|---|---|
| `/{locale}` | Home | — |
| `/{locale}/lots` | Lot search & filters, grid/list view, save search (signed in) | `q`, `category`, `house`, `when`, `sort`, `page` |
| `/{locale}/auctions` | Auctions index (phase badges: upcoming, advance bids, live, ended, historical) | `when`, `house`, `sort`, `page` |
| `/{locale}/houses` | House directory | — |
| `/{locale}/houses/{h}` | House profile, follow button, upcoming/past auctions | — |
| `/{locale}/houses/{h}/auctions/{a}` | Catalogue: phase banner (countdown, reminder, LIVE + enter room, ended/historical notice), filters, results | `q`, `category`, `result` (`sold`·`unsold`·`withdrawn`, finished sales), `minPrice`, `maxPrice`, `sort` (`catalog`·`price_asc`·`price_desc`·`sold_desc`·`sold_asc`), `page` |
| `/{locale}/houses/{h}/auctions/{a}/lots/{n}` | Lot page: gallery + full-screen viewer, prev/next, back to catalogue (keeps filters), favourite, share, question to the house, state-aware price/result, bid panel only while the engine accepts bids, estimated cost, more lots | — |
| `/{locale}/houses/{h}/auctions/{a}/live` | Buyer live room | — |
| `/{locale}/live` | Live auctions now | — |
| `/{locale}/hall` | Hall display (display secret in the URL fragment) — no site chrome | — |
| `/{locale}/login`, `/register`, `/forgot-password`, `/reset-password` | Authentication. `next` = page to return to (validated: same site, locale path, no `//`, `\` or `..`) | `next` |
| `/{locale}/account` | Personal account overview | — |
| `/{locale}/account/profile` · `/favorites` · `/notifications` · `/bids` · `/wins` · `/registrations` · `/following` · `/searches` · `/settings` | Personal account areas (settings include notification preferences, password, sessions, deactivation) | `when` (favourites), `group`, `unread` (notifications), `page` |

## Management system

| Route | Page | Access |
|---|---|---|
| `/{locale}/management` | Entry: opens the only workspace directly, else workspace chooser with open tasks; `?tab=tasks` = management alerts | any house membership or SUPER_ADMIN, else 404 |
| `/{locale}/management/platform` + `/houses`, `/houses/{h}`, `/users`, `/users/{id}`, `/auctions`, `/live`, `/categories`, `/pricing`, `/content`, `/integrations`, `/broadcasts`, `/health`, `/audit`, `/security`, `/settings` | Platform administration | platform permissions |
| `/{locale}/management/houses/{h}` + `/auctions`, `/auctions/new`, `/auctions/{a}[/catalog\|/import\|/media\|/publish\|/preview\|/bidding\|/live[/studio\|/auctioneer\|/broadcast\|/room]]`, `/catalogs`, `/bidders`, `/inquiries`, `/live`, `/results`, `/reports`, `/team`, `/activity`, `/settings` | House workspace | active membership + per-page permission (API-enforced) |

Legacy paths redirect: `/{locale}/admin[/*]` → `/{locale}/management/platform[/*]`, `/{locale}/manage` →
`/{locale}/management`, `/{locale}/manage/{h}[/*]` → `/{locale}/management/houses/{h}[/*]`.

How unknown and invalid requests behave:
- **Unknown, draft or mismatched resources:** HTTP **404** with a localised not-found page.
- **Malformed percent-encoding:** HTTP 400 (`src/proxy.ts`).
- **Same-origin proxy:** `/api/*` and `/media/u/*` on the web origin are forwarded to the API.

## Public API (`apps/api`, prefix `/api/v1`)

OpenAPI: `GET /api/docs` (UI), `GET /api/docs/openapi.json`. Static copy: [`docs/api/openapi.json`](api/openapi.json).

| Method & path | Description |
|---|---|
| `GET /houses`, `GET /houses/{h}` | Houses |
| `GET /auctions`, `GET /houses/{h}/auctions/{a}` | Auctions; Phase 04.6 adds `phase`, `isHistorical`, `registrationOpen` |
| `GET /houses/{h}/auctions/{a}/lots` | Catalogue; Phase 04.6 filters `q`, `category`, `result`, `minPrice`, `maxPrice`, sorts `sold_desc`/`sold_asc` |
| `GET /lots` | Search |
| `GET /houses/{h}/auctions/{a}/lots/{n}` | Lot detail; lot DTOs carry `result {state, price, priceBasis}`, `currentBid`, `bidCount` |
| `POST /houses/{h}/auctions/{a}/lots/{n}/inquiries` | Question to the house (signed in; 3 / 10 min, 10 / day per user; duplicates refused) |
| `GET /categories`, `GET /health`, `GET /health/ready` | — |

### Personal account (`/me`, signed in, own data only)

| Method & path | Description |
|---|---|
| `GET /me/overview` | Counters |
| `GET /me/management-tasks` | Open tasks of the user's own workspaces (platform block for super admins) |
| `GET /me/favorites` (`when`), `GET /me/favorites/keys` (`house`, `auction`), `POST /me/favorites`, `POST /me/favorites/remove`, `POST /me/favorites/merge` | Favourites (idempotent; guest merge without duplicates) |
| `GET /me/following`, `GET/PUT/DELETE /me/following/{h}` | Followed houses |
| `GET/POST /me/saved-searches`, `PATCH/DELETE /me/saved-searches/{id}` | Saved searches (structured criteria only) |
| `GET/PUT /me/reminders/{h}/{a}` | "Remind me" for an upcoming sale |
| `GET /me/bids`, `GET /me/wins` | Engine-backed bids and awards |
| `GET /me/notifications` (`group`, `unread`), `GET /me/notifications/count`, `POST /me/notifications/{id}/read`, `POST /me/notifications/read-all` | Notification centre |
| `GET/PUT /me/notification-preferences` | Per-type in-app / email, live-room sounds, marketing consent |

### House workspace and platform additions (Phase 04.6)

| Method & path | Permission |
|---|---|
| `GET /manage/houses/{h}/inquiries` (`status`), `PATCH /manage/houses/{h}/inquiries/{id}` | `bidders.view` / `bidders.review` |
| `GET /admin/system/broadcasts` (`test=1`) | `platform.system` |

Bounds: `page` 1–500, `pageSize` 1–60; unknown query parameters return 400.

## Package 03 — bidding endpoints

Snapshots, history, events and streams; bidder commands; staff rules, engine commands, corrections. See [BIDDING_API.md](BIDDING_API.md).
