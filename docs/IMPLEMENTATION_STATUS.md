# Implementation status

_Last updated: 2026-11-30, end of **package 01** (Foundation + public read-only catalogue). Rollout gate 1 in [ARCHITECTURE.md](ARCHITECTURE.md)._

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

## Historical import follow-ups (Tiferet)

- **Rights:** Tiferet is `AUTHORIZED` (text, images, publish) on the project owner's in-session confirmation; Genazym and Torah Auctions stay `UNVERIFIED`. Two Tiferet auctions are imported (sale-71, sale-72) and published.
- **Sold price:** `LotSummaryDto.soldPrice` is returned only for `SOLD` lots and shown on lot cards and the lot page.
- **Auction and house images:** the Bidspirit feed has none, so they are supplied manually: `pnpm media:set --house <slug> --auction <slug> --cover <file>` or `--logo <file>` (migration `house_logo` adds `auction_house.logo_asset_id`, composite FK `(logo_asset_id, id)`). Historical auctions without their own cover show no image instead of lot 1's photo. `HouseRefDto.logo` is shown on auction cards and the house page.
- **Not run:** integration, e2e and build for this change; `pnpm lint` fails on a pre-existing irregular-whitespace error in `packages/contracts/src/money.ts`. `docs/api/openapi.json` was not regenerated.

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
