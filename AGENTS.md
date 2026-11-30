# AGENTS.md — standing instructions for all coding agents

These rules apply to every human or AI agent changing this repository. They stay in force until changed here. Read them before editing code.

## 1. Sources of truth (read before changing code)

1. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): architecture baseline, invariants and rollout gates.
2. [`design/find_v3_design_reference.html`](design/find_v3_design_reference.html): the **visual** reference only. It is not production code and not business logic. Never copy its demo toolbar, fake bidding simulation or demo modals into the product.
3. [`docs/adr/`](docs/adr/): accepted decisions. If you change a decision, add a new ADR; don't rewrite history.
4. [`docs/IMPLEMENTATION_STATUS.md`](docs/IMPLEMENTATION_STATUS.md): what exists and what doesn't. Update it with every work package.

## 2. Scope discipline

- Work in **packages**, following the rollout gates in ARCHITECTURE.md, and stop at the end of the requested package.
- Do not start auth, payments/settlement, WebSockets/realtime, the bid engine or ERP features unless that package is explicitly requested.
- Never add fake features: no mock auth, fake dashboards, fictitious "current bid" values or simulated live state. Unavailable actions are visibly disabled and explained.
- Don't promise features in docs or UI that aren't implemented.

## 3. Architecture rules

- **Modular monolith.** API modules are split by domain (`tenancy`, `catalog`, `media`, `health`, and later `identity`, `participation`, `bidding` and so on), not by endpoint.
- **The web app never touches the database.** It reads only the public API through [`apps/web/src/lib/api.ts`](apps/web/src/lib/api.ts), server-side. Browsers use the same-origin `/api/v1` proxy.
- **Contracts are safe DTOs** ([`packages/contracts`](packages/contracts)):
  - Never return raw Prisma rows.
  - Never expose internal IDs, `house_id`, publication workflow fields, reserves, proxy maximums, contact details or staff notes.
- **Public visibility has exactly one definition:** [`apps/api/src/modules/catalog/visibility.ts`](apps/api/src/modules/catalog/visibility.ts). Every public query composes `publicHouseWhere`, `publicAuctionWhere` and `publicLotWhere`, including counts and aggregates.
- **Tenant scoping is enforced in the database.** Child rows carry `house_id` and reference their parent through composite `(id, house_id)` foreign keys. Keep that pattern for every new tenant-owned table.
- **Brand:** read the product name and wordmark only from `BRAND` in `@find/config`.

## 4. Data rules

- **Money:**
  - Store integer minor units (`BIGINT`) plus an ISO 4217 currency, with one currency per sale.
  - At JSON boundaries, money is a decimal **string**.
  - Never use floats or JS `number` for money.
  - Format with `apps/web/src/i18n/format.ts`.
- **Time:** store `TIMESTAMPTZ` in UTC and display in the IANA timezone of the auction or house.
- **Identifiers:** IDs are UUIDv7, internal and immutable. Public URLs use slugs (unique per house for auctions) and lot numbers (unique per auction, upper-case, `^[0-9]{1,6}[A-Z]{0,2}$`).
- **Migrations:** always go through migrations (`prisma migrate dev --create-only`, then review the SQL, then `migrate deploy`). Invariants Prisma can't model, such as CHECK constraints and locks, go in reviewed SQL.
- **Never run `migrate reset`, `db push --force-reset`, `DROP` or `TRUNCATE` against an existing database.** Tests use `TEST_DATABASE_URL` only, and its name must contain `test`.
- **Seeds:** keep them idempotent (upsert by natural key). Seed data is fictional, and the docs must say so.

## 5. UI rules

- **Design tokens:** use the CSS variables in [`packages/ui/src/styles/tokens.css`](packages/ui/src/styles/tokens.css). No raw colours, radii or spacing in components.
- **Modern Premium:** white surfaces, deep blue `#203951`, warm `#F5F2EC` bands, ink `#182735`, pill buttons, 10px image radius, Noto Sans Hebrew, minimal styling. No decorative gradients and no generic SaaS look.
- **RTL/LTR:**
  - Use CSS logical properties only (`margin-inline-start`, `inset-inline-end` and so on).
  - Hebrew is the default locale; English is secondary.
  - Wrap **only** numbers and prices in `<Amount>`/`<bdi>`, which render as an LTR isolate. Never wrap phrases.
- **Translations** live in `apps/web/src/i18n/dictionaries/*`. Components in `@find/ui` receive text through props and contain no copy. The English dictionary must type-check against the Hebrew shape.
- **Accessibility:**
  - Keyboard reachable, visible focus, landmark roles and labels.
  - Status is never conveyed by colour alone: badges carry text and a mark shape.
  - Disabled actions explain why.
- **Routing state:** filters, sort and pagination live in URL query params. Parse them defensively; see `apps/web/src/lib/search-params.ts`.
- **Loading boundaries:** detail routes must not stream before `notFound()`, so missing resources return a real HTTP 404. Keep `loading.tsx` on list routes only.

## 6. Quality gates (run before declaring work done)

```powershell
pnpm lint; pnpm typecheck; pnpm test; pnpm test:integration; pnpm build; pnpm test:e2e
```

- Add tests with every behaviour change: unit tests for pure logic, integration tests for API and DB behaviour, e2e for user flows.
- Report real results only. If a check could not run (for example, no database), say so explicitly and mark it as not run.
- Don't disable lint rules or skip tests to get green; fix the cause or document why.

## 7. Security and operations

- **Secrets** never go in git, URLs, logs, client bundles or test output. `.env` is git-ignored; `.env.example` holds placeholders only.
- **Logs** are structured JSON lines:
  - Include request IDs.
  - Never log query strings, headers, bodies or connection strings.
  - The logger redacts secret-like keys.
- **Errors** use the `{ error: { code, message, details?, requestId? } }` envelope and never leak internals.
- **Never deploy, provision cloud resources, or perform paid actions without explicit approval.**
- **Never commit or push without explicit approval.**

## 8. Conventions

- TypeScript `strict`, ESM throughout (`"type": "module"` in Node packages), `.js` suffixes on relative imports in Node packages.
- Exact dependency versions plus `pnpm-lock.yaml`. Upgrade deliberately and record notable changes in an ADR.
- No scraping, and no use of third-party proprietary code, design or data.
