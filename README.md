# FIND — independent auction marketplace

> **FIND is a working name.** The brand is defined once in [`packages/config/src/brand.ts`](packages/config/src/brand.ts).

This repository holds **package 01**: the foundation plus a working, read-only public marketplace backed by PostgreSQL:

- **Data and API:** a real database, a versioned REST API with OpenAPI docs, and an idempotent seed of illustrative data.
- **Website:** a bilingual (Hebrew RTL / English LTR) Next.js site built on a shared design system that follows the **Modern Premium** reference in [`design/find_v3_design_reference.html`](design/find_v3_design_reference.html).

Out of scope here: bidding, accounts and payments. See [`docs/IMPLEMENTATION_STATUS.md`](docs/IMPLEMENTATION_STATUS.md) for what is done and what comes next.

| | |
|---|---|
| Architecture | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · decisions in [`docs/adr/`](docs/adr/) |
| Database | [`docs/DB_SCHEMA.md`](docs/DB_SCHEMA.md) · seed data: [`docs/SEED_DATA.md`](docs/SEED_DATA.md) |
| Routes & API map | [`docs/ROUTES.md`](docs/ROUTES.md) · OpenAPI: [`docs/api/openapi.json`](docs/api/openapi.json) |
| Operations (logs, errors, rate limits) | [`docs/OPERATIONS.md`](docs/OPERATIONS.md) |
| Rules for coding agents | [`AGENTS.md`](AGENTS.md) |

## Repository layout

```
apps/
  api/        NestJS 12 REST API (modular monolith) — /api/v1, OpenAPI at /api/docs
  web/        Next.js 16 App Router public site — /he (default), /en
packages/
  config/     Shared TS/ESLint config + central BRAND
  contracts/  Public DTO types, enums, query bounds, exact money helpers
  db/         Prisma 7 schema, SQL migrations, seed, client factory (server-only)
  ui/         Design system: CSS-variable tokens + accessible React components
design/       Design reference (visual reference only, not production code)
docs/         Architecture, ADRs, schema, routes, status, operations
scripts/      Placeholder image generator, optional local PostgreSQL helper
```

## Prerequisites

- **Node.js** ≥ 22.12. Node 24 LTS is recommended, and CI uses 24. Several dev tools declare `^22.13`; this repository has been verified on 22.12. See [ADR 0002](docs/adr/0002-runtime-and-tooling-compatibility.md).
- **pnpm** 10, via `corepack enable` or `npm i -g pnpm@10`.
- **PostgreSQL** 15 or newer. Pick one of the options below; Docker is **not** required.

## Database options

You need two databases, set in `.env`:
- **`DATABASE_URL`:** the development database.
- **`TEST_DATABASE_URL`:** a dedicated, disposable database for tests. Its name must contain `test`.

**A. Existing local PostgreSQL** (for example the EDB Windows installer):

```powershell
# in psql as a superuser
CREATE ROLE find LOGIN PASSWORD '<choose-a-password>';
CREATE DATABASE find_dev OWNER find;
CREATE DATABASE find_test OWNER find;
```

**B. Project-local cluster without Docker.** This runs on port 5433 and never touches other installations. It writes both URLs to `.env` and doesn't print the password.

```powershell
powershell -ExecutionPolicy Bypass -File scripts/local-db.ps1 init     # once
powershell -ExecutionPolicy Bypass -File scripts/local-db.ps1 start    # after a reboot
```

**C. Docker (optional):** `docker compose up -d`. The URLs are listed in [`docker-compose.yml`](docker-compose.yml).

**D. Managed test database** (Neon or similar): put its URL in `TEST_DATABASE_URL`. Never use a production database.

## Setup and run (PowerShell)

```powershell
Copy-Item .env.example .env        # then edit DATABASE_URL / TEST_DATABASE_URL (skip if local-db.ps1 init did it)
pnpm install
pnpm build:packages                # contracts, config, db (+ Prisma client)
pnpm db:migrate                    # prisma migrate deploy — applies SQL migrations, never resets
pnpm db:seed                       # idempotent illustrative data
pnpm dev                           # API :4000 + web :3000
```

| URL | |
|---|---|
| http://localhost:3000 | Website (redirects to `/he`) |
| http://localhost:3000/en | English |
| http://localhost:4000/api/v1/health/ready | API readiness (DB check) |
| http://localhost:4000/api/docs | Swagger UI. Also proxied same-origin at `http://localhost:3000/api/docs` |
| http://localhost:4000/api/docs/openapi.json | OpenAPI JSON |

Production-style run: `pnpm build` then `pnpm start`.

## Quality checks

```powershell
pnpm lint                  # ESLint (TS, Next.js, a11y rules)
pnpm typecheck             # tsc --noEmit everywhere
pnpm test                  # unit tests (no DB needed)
pnpm test:integration      # API against TEST_DATABASE_URL (migrate deploy + seed first)
pnpm build                 # all packages and apps
pnpm test:e2e              # Playwright smoke, desktop + 390px. Needs `pnpm build` first;
                           # starts its own API :4100 / web :3100 on TEST_DATABASE_URL
pnpm check                 # lint + typecheck + test + build
```

First e2e run: `pnpm --filter @find/web exec playwright install chromium`.

If `TEST_DATABASE_URL` is missing:
- **Integration tests** are reported as **skipped**, never faked.
- **E2E tests** refuse to start.

CI runs the full chain on GitHub Actions with a PostgreSQL service ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)).

## Other commands

```powershell
pnpm db:migrate:dev -- --name <change>     # author a new migration (development DB only)
pnpm db:status                              # migration status
pnpm --filter @find/api openapi             # regenerate docs/api/openapi.json (after building the API)
node scripts/generate-placeholders.mjs      # regenerate placeholder SVGs
```

## Illustrative data

All houses, auctions, lots, prices and images are **fictional**, written or generated for this project. Nothing was scraped. See [`docs/SEED_DATA.md`](docs/SEED_DATA.md).
