# FIND — architecture baseline v0.1

FIND is a working name for an independent auction marketplace. The initial product is the marketplace and auction-house operational portal, not warehouse, inventory, photography, consignor ERP or accounting. Future ERP clients integrate through documented APIs. No Bidspirit code, private data or credentials are required.

## Technical baseline
- TypeScript strict; Node.js active LTS and mutually compatible stable dependency versions; pnpm workspaces, locked versions, CI. Next.js App Router public marketplace and protected route groups; NestJS REST API with OpenAPI; PostgreSQL; Prisma migrations and explicitly reviewed SQL where locks are required. Use integer minor units for money (bigint where appropriate; decimal strings at JSON boundaries), ISO 4217 currency, UTC timestamptz and IANA display timezone. One sale has one bidding currency; buyer's premium/tax settings versioned, currency conversion informational only.
- Modular monolith API. Separate modules by domain, not by HTTP endpoints. Worker in same repository, later separate process. PostgreSQL authoritative; Redis optional for rate limits/cache/pubsub, never authoritative for bids. S3-compatible private staging/public approved image objects and CDN, signed uploads with content checks later. Search starts with PostgreSQL search plus trigram indexes after measurement; dedicated search only if warranted. Docker optional for local dependencies, not mandatory. Use one region for initial auction writes. No live money deployment until readiness gate.
- Suggested deploy: separate web/API/worker services on Railway or equivalent, managed PostgreSQL (Neon or equivalent), S3-compatible R2, Redis when needed, provider-backed email. Hosting not provisioned or committed. Same-origin API proxy for session cookies; separate security checks on WebSocket connections and rooms. No secrets in git, URLs, logs or browser bundles.

## Boundaries
apps/web, apps/api, apps/worker (when needed); packages/ui, packages/contracts, packages/db, packages/config; docs/adr, design. Backend modules: identity, tenancy, catalog, media, participation, bidding, realtime, auction operations, settlement, notification, audit, platform admin, integration. A bid command is accepted only by the bidding service. Contracts carry safe DTOs, not raw DB records. No frontend direct DB access. Tenant scoped writes and reads are enforced server-side; membership is scoped to house and bidder approvals are separate from staff roles. Super admin access is explicit and audited, MFA before production. Public APIs return published data only. Never expose reserve amounts, proxy maximums, contact details or staff-only notes via public APIs, search or events.

## Auction engine invariants (later milestone)
Define states and transitions explicitly (auction DRAFT/PUBLISHED/OPEN/PAUSED/CLOSED/CANCELLED; lot QUEUED/OPEN/PAUSED/SOLD/UNSOLD/WITHDRAWN). Timed lots may operate concurrently; live sale permits at most one open lot. Commands: open, bid, set proxy max, pause/resume, close/pass, correct through authorized compensating event. Validate participation, amount/increment, state, server deadline and limit. Bid, proxy and close commands lock the same authoritative aggregate in a documented lock order. Serialize commands affecting shared bidder budget/credit or defer aggregate budget feature until safe. Tie precedence and increment boundaries must be specified/tested; no hidden reserve leakage. Unique idempotency key scoped to actor/command with payload hash; replay same result, reject conflicting payload. Atomic update of current state, accepted bid/event, sequence number and outbox record. Server confirms only after commit. Roll back all on failure. WebSocket is notification transport, not truth; reconnect fetches snapshot + events after cursor; duplicates and gaps handled; disable submit when not synchronized. Timed auction deadlines use database/server UTC time, idempotent close job, anti-sniping update in same lock/transaction. Worker outbox at-least-once, consumers deduplicate. Persist audit and correction history; test concurrent bidders, closing races, duplicate requests, lost acknowledgments, failures before/after commit, reconnect, unauthorized roles, proxy ties, increment thresholds, expiry, worker retries, money rounding. No automatic bids initiated by AI.

## Auction engine (package 03 — implemented, test harness only)
The invariants above are implemented by `apps/api/src/modules/auction-engine` (pure domain + PostgreSQL command processing + transactional outbox + realtime fan-out). Deviations and refinements, recorded in ADRs 0009–0012:
- auction and lot execution states keep the existing columns (`auction.run_state`, `lot.status`) with added values PRE_BIDDING, CANCELLED (auction) and PRE_BIDDING, CLOSING, CANCELLED (lot); publication state stays separate;
- shared/exclusive PostgreSQL advisory locks serialise auction-level and bidder-level changes fairly (row-level FOR SHARE starved operator commands under load); lot commands lock the lot's bidding-state row;
- realtime uses PostgreSQL LISTEN/NOTIFY between instances and server-sent events to browsers (no Redis or WebSocket dependency yet); the outbox remains the reliable path;
- all database sessions run in UTC.
Details: AUCTION_ENGINE.md, BIDDING_RULES.md, AUCTION_STATE_MACHINE.md, AUCTION_EVENTS.md, CONCURRENCY_STRATEGY.md, BIDDING_API.md, AUCTION_TEST_REPORT.md.

## Rollout gates
1 Foundation + public read-only catalog (DB-backed, seed, contracts, UI, CI).
2 Identity + house portal + catalog publishing + media/import + buyer approval (tenant isolation, genuine auth and protected mutations).
3 Transactional bid engine + pre-bids + proxy + eligibility (test harness only, no live production money).
4 Live auction room + clerk + realtime + reconnect + floor/phone bids + monitoring + rehearsal.
5 Timed auctions + anti-sniping + schedule + parallel lots + recovery.
6 Settlement + wins, invoices/payment-provider links, fees, results, direct-to-house payment; no card storage; verify legal and financial requirements.
7 Marketplace growth + search, watchlist, notifications, historic results, house profiles, platform admin operations, API/webhooks; AI optional, only grounded data.
8 Production readiness + security review, backup restore rehearsal, load and chaos tests, observability, accessibility, real pilot with house and rollback plan. Security and tests start in phase 1, not phase 8.

## Non-goals for initial release
ERP stock, warehouse, consignors, accounting, image capture, native apps, AI catalog writing, global payment custody, simultaneous sale on external auction platform. No copy of Bidspirit proprietary design or private data.
