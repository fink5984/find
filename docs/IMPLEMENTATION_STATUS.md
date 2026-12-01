# Implementation status

_Last updated: 2026-12-02, **Phase 04.7** on branch `phase-04.7` (not pushed, not deployed). Full report: [PHASE_04_7_REPORT.md](PHASE_04_7_REPORT.md). Phase 04.6 is merged into `main`. Earlier packages follow below._

## Phase 04.7 — product design, commercial UX, design system (summary)

- **Design system:** calmer weights, tighter radii, one definition per component, rules in [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md).
- **Results:** typography instead of coloured boxes; finished catalogues show results only; opening price and estimate on the lot page.
- **Catalogue:** new lot card (one lot number, images whole at the catalogue's real ratio, thumbnails via `srcset`), compact toolbar and a phone filter sheet.
- **Pages:** home, sale, lot, houses directory, house storefront, account, notifications, header.
- **Money:** symbol-first format in every locale (`$3,200`).
- **Functional:**
  - sale duplication;
  - CSV exports (catalogue/results/registrations);
  - catalogue editor autosave with conflict handling;
  - two-factor authentication with API-side enforcement for staff (`security.staffMfaRequired`).
- **New migration:** `20261202090000_phase047_two_factor` (additive). Not applied to Neon yet.
## Phase 04.6 — consolidation, separation, account (summary)

- **Two interfaces:** public site and management system have separate layouts. Management lives under `/{locale}/management`, opens in a new tab and uses the same session; it is ready for a sub-domain ([MANAGEMENT_SEPARATION.md](MANAGEMENT_SEPARATION.md)).
- **Catalogue:** one column on phones and uncropped images; grid/list view; prominent results with state-aware prices from the API; in-sale filters; finished sales without participation (API-enforced).
- **Lot page:** gallery viewer, navigation, favourite, share, question to the house, estimated cost.
- **Buyer account (DB-backed):**
  - favourites synced across devices, follows, saved searches, reminders;
  - my bids and wins from the engine;
  - notification centre and preferences ([NOTIFICATIONS.md](NOTIFICATIONS.md)).
- **Management:** buyer questions; Super Admin broadcasting page with measured usage ([LIVEKIT.md](LIVEKIT.md)).
- **Not verified:** real LiveKit streaming (no credentials). See the report for everything else that is open.

---

## Completed in package 03 — auction engine

Engine overview: [AUCTION_ENGINE.md](AUCTION_ENGINE.md). Measured results: [AUCTION_TEST_REPORT.md](AUCTION_TEST_REPORT.md).

**Implemented and tested against real PostgreSQL**
- **Domain module** `apps/api/src/modules/auction-engine`: a pure domain (money, increments, rules, resolution, limits, reserve, eligibility, state machines, lot aggregate), PostgreSQL infrastructure, command processing, outbox, realtime and HTTP layers. ADRs 0009–0012.
- **Bidding:**
  - direct bidding;
  - private maximum (proxy) bids: create, raise, lower where allowed, cancel where allowed; resolved in one step;
  - absentee/advance bids with IMMEDIATE or AT_OPEN resolution and a server-clock cutoff;
  - configurable increments (house-reusable immutable schedules, ladder validation);
  - opening-price rule; jump and off-increment policies;
  - confidential reserves with public met/not-met, close outcomes SOLD / UNSOLD / RESERVE_NOT_MET, and an authorised override;
  - approval integration (package 02), per-bid, per-lot and aggregate limits (`MAX_COMMITMENT`).
- **Rules:** versioned and audited; prohibited changes are refused after bidding starts.
- **State machines:** auction (pre-bidding/start/pause/resume/complete/cancel) and lot (open/pause/resume/closing/close/pass/withdraw/cancel/reopen), with per-command permissions. A LIVE sale allows one open lot.
- **Awards:** one per sold lot, `AWAITING_SETTLEMENT` (settlement boundary for package 06).
- **Corrections:** VOID_BID and VOID_AWARD, plus RESERVE_OVERRIDE records; append-only, with reason, actor, and previous/corrected state.
- **Concurrency and idempotency:**
  - idempotency for every bidder and operator command (durable, payload-hashed, replays identical results);
  - documented lock order with fair advisory locks; lock-then-read under READ COMMITTED;
  - bounded retries; backpressure gate; per-actor rate limit.
- **Events and delivery:**
  - append-only event history with contiguous private and public sequences per lot and per auction;
  - transactional outbox with lease-based, order-preserving, at-least-once dispatch (in-process or separate worker);
  - PostgreSQL LISTEN/NOTIFY fan-out across instances;
  - server-sent event streams (public, bidder-private, staff);
  - snapshot and events-after-sequence recovery.
- **Historical protection:** imported historical auctions are refused at API, domain and database level, and their results are unchanged.
- **Web:** the lot page shows a live bid panel built from existing design-system components (Hebrew RTL and English LTR) where bidding is initialised:
  - server-confirmed outcomes only, with a pending state;
  - recovery by idempotency key after a lost connection;
  - gap and duplicate handling.

  Historical and uninitialised sales keep the static box.
- **Simulator and benchmark:** `pnpm sim …` (test/sim database only, sandbox auctions never public), with scenarios, invariant verification, event replay and a multi-process benchmark.

**Schema:** three additive migrations (see DB_SCHEMA.md). They were applied to the local **test** database only. They are **not** applied to the development (Neon) database. Run `pnpm db:migrate` when you decide to.

**Test results (final runs):**
- lint ✅ (1 pre-existing warning);
- typecheck ✅;
- unit ✅ 180 (53 engine domain tests, including property tests);
- integration ✅ 132 passed + 1 placeholder skip (engine: 18 HTTP, 10 concurrency, 8 recovery);
- build ✅;
- e2e ⚠️ 32 passed / 1 failed: the pre-existing package-02 dashboard overflow at 390 px. The bidding workflow e2e passed in a separate run of its project.

**Not in package 03 (intentionally):** Live Auction Studio and auctioneer UI (04), timed-auction scheduler and anti-sniping (05), payments, invoices and settlement (06), Redis, a WebSocket gateway, production deployment, and real-money use.

**Open items before real use:** see AUCTION_ENGINE.md "Production readiness" and "Known limitations".

---

## Completed in package 01

**Foundation**
- pnpm monorepo with `apps/api`, `apps/web`, `packages/{contracts,db,ui,config}`. Versions are exact and locked ([ADR 0001](adr/0001-monorepo-and-stack.md)). ESM throughout ([ADR 0003](adr/0003-esm-everywhere.md)).
- Strict TypeScript, ESLint (TS, Next.js, jsx-a11y), Vitest, Playwright, and GitHub Actions CI with a PostgreSQL service.
- Windows-first local setup without Docker: a project-local PostgreSQL cluster plus `scripts/local-db.ps1`. Docker Compose is optional ([ADR 0008](adr/0008-local-databases-and-test-safety.md)).

**Database** ([DB_SCHEMA.md](DB_SCHEMA.md))
- **Tables:** `auction_house`, `auction`, `lot`, `lot_image` and `category`. Tenant integrity is enforced by composite `(id, house_id)` foreign keys.
- **Constraints:** CHECK constraints for slugs, currencies, lot numbers, money and dates.
- **Migrations only:** one reviewed migration, applied with `migrate deploy`.
- **Seed:** idempotent, fictional data covering 3 public houses, 5 public auctions, 33 public lots, plus hidden draft, cancelled and draft-house fixtures ([SEED_DATA.md](SEED_DATA.md)).

**API** (`/api/v1`, [ROUTES.md](ROUTES.md), [OpenAPI](api/openapi.json))
- **Endpoints:** houses list/detail, auctions list/detail, auction lots, lot search/detail, categories, and health/readiness.
- **Guarantees:**
  - safe DTOs only, with a single public-visibility definition;
  - bounded pagination, sort whitelists, and 400 for unknown parameters;
  - structured errors with request IDs and structured JSON logs.

**Design system** (`@find/ui`)
- **Tokens:** one CSS-variable token file, following the Modern Premium reference.
- **Components:** Button, SearchForm, SiteHeader/Nav, FilterChips/FilterList, LotCard, AuctionCard/AuctionRow, Badge, Dialog (native `<dialog>`), Skeleton/LotGridSkeleton, Pagination, Empty/Error states, Breadcrumbs, PageHead, Amount, Icon.
- **Approach:** RTL/LTR via logical properties. No translations inside components.

**Website** (`/he` default RTL, `/en` LTR)
- **Pages:** home, all lots (search and filters with query params and pagination), auctions index, houses directory, house profile, auction catalogue, and lot page with gallery and enlarge dialog.
- **Real data only:** prices are the starting price and estimate from the database. The bid button is disabled and explained.
- **States:** loading, error and empty states. Missing, draft or mismatched resources return a real 404.
- **Language switch:** keeps the current page.
- **Behaviour:**
  - responsive at desktop, 900px and 390px;
  - same-origin API proxy;
  - self-hosted Noto Sans Hebrew.

## Test results (real runs on Node 22.12.0, Windows 11, PostgreSQL 17)

| Check | Result |
|---|---|
| `pnpm lint` | ✅ 6 workspaces, 0 problems |
| `pnpm typecheck` | ✅ all workspaces |
| Unit (`pnpm test`) | ✅ 53 passed: contracts 9, ui 7, web 8, api 29 |
| Integration (`pnpm test:integration`, `find_test`) | ✅ 32 passed. 1 "skipped" is the placeholder suite that only reports when no test DB is configured |
| Build (`pnpm build`) | ✅ all packages, API and web |
| E2E (`pnpm test:e2e`, desktop 1440 + mobile 390) | ✅ 21 passed. 1 skipped by design (keyboard test runs on desktop only) |

What the integration and e2e suites cover:
- **Draft exclusion** in lists, details and counts.
- **Mismatched house/auction/lot:** 404 in the API and the web; the database rejects cross-house rows.
- **Search:** Hebrew and English text, lot numbers, literal wildcards.
- **Pagination and sorting.**
- **Validation:** 400s.
- **DTO hygiene:** no internal fields in responses.
- **Seed idempotency.**
- **User flows:** home → catalogue → lot, header search, pagination, filter/sort in the URL, language switch with RTL→LTR.
- **Layout and keyboard:** no horizontal overflow at 390px and desktop; skip-link keyboard focus.

**Not yet verified:** GitHub Actions CI is configured but has not run, because the repository is not a git repository yet and nothing was pushed.

**Observed and handled:**
- **E2E flakiness:** one early e2e run had a transient web→API failure at cold start, and one later run hit the 5-second assertion timeout on a loaded machine. Fixes: a single retry on connection-level errors, `api_unreachable` cause logging, a 10-second expect timeout, and at most 4 local workers. Four subsequent full runs were all green.

## Historical import (Phase 02.5)

Full details and measured results: [HISTORICAL_IMPORT.md](HISTORICAL_IMPORT.md).

- **Rights:** Tiferet and Genazym are `AUTHORIZED` (text, images, publish) on the project owner's confirmation. Torah Auctions stays `UNVERIFIED`.
- **Imported and published:** 2 auctions per house (Tiferet sale-71, sale-72; Genazym sale-22, sale-23), 346 lots, 2,791 images.
- **Verified against the source:** every lot is present, and results and prices match exactly. 4 images are not attached:
  - 2 return 403 at the source.
  - 2 are byte-identical duplicates of another image on the same lot.
- **Not yet done:**
  - Importing the remaining 70 Tiferet and 21 Genazym auctions.
  - Removing the demo data. This needs approval.
- **Review fixes (2026-11-30):**
  - The importer now accepts GIF images. 7 primary/gallery images were recovered with `retry-images`.
  - 3 stale `RUNNING` jobs were marked `INTERRUPTED`.
  - Invisible characters in a `money.ts` regex were replaced by escapes, which fixes the lint error.
- **Sold price:** `LotSummaryDto.soldPrice` is returned only for `SOLD` lots and shown on lot cards and the lot page.
- **Auction and house images:** the Bidspirit feed has none, so they are supplied manually: `pnpm media:set --house <slug> --auction <slug> --cover <file>` or `--logo <file>` (migration `house_logo` adds `auction_house.logo_asset_id`; `house_logo_single_fk` replaces its composite FK, which broke house creation, with a single FK plus a trigger requiring the logo to belong to the same house). Historical auctions without their own cover show no image instead of lot 1's photo. `HouseRefDto.logo` is shown on auction cards and the house page.
- **Not run:** integration, e2e and build for this change. `docs/api/openapi.json` was not regenerated.

## Not in package 01 (intentionally)

- Authentication, accounts, the house portal, publishing workflows and media upload (package 02).
- Bid engine, pre-bids, proxy bids and eligibility (03). Live room, WebSockets and clerk (04). Timed auctions and anti-sniping (05). Settlement (06).
- Watchlist, notifications, historic results and trigram search (07). Production readiness (08).
- Rate limiting is planned, not enforced ([OPERATIONS.md](OPERATIONS.md)). There is no worker process, no Redis, no cloud deployment and no CSP on the web app yet.

## Dependencies and environment

- Node ≥ 22.12 (24 LTS recommended), pnpm 10, and PostgreSQL 15+.
- Playwright Chromium for e2e.
- No external services or cloud accounts.

## Next package: 02 (Identity + house portal + catalogue publishing)

Per ARCHITECTURE.md:
- Genuine authentication with session cookies through the same-origin proxy.
- House membership and staff roles.
- Tenant-scoped protected mutations: create and edit auctions and lots, publish and unpublish.
- Media upload with signed URLs (staging → approved).
- CSV import and buyer-approval requests.
- Audit records.
- CSP with nonces.
- Enforced rate limits on auth endpoints.
