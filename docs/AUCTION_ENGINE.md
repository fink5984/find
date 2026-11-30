# Auction engine (package 03)

The auction engine accepts or rejects every bid and every execution-state change of a FIND sale. It is the only component allowed to do so (ARCHITECTURE.md: "a bid command is accepted only by the bidding service").

**Not a live-money system yet.** It runs against isolated test and simulation databases only. Real-money use waits for rollout gate 8 (see "Production readiness" below).

| Topic | Document |
|---|---|
| Bidding rules, increments, proxy algorithm, reserve, limits, rules versioning | [BIDDING_RULES.md](BIDDING_RULES.md) |
| Auction and lot states, transitions, permissions | [AUCTION_STATE_MACHINE.md](AUCTION_STATE_MACHINE.md) |
| Events, visibility, outbox, realtime, recovery | [AUCTION_EVENTS.md](AUCTION_EVENTS.md) |
| Transactions, lock order, idempotency, retries | [CONCURRENCY_STRATEGY.md](CONCURRENCY_STRATEGY.md) |
| HTTP contracts and error codes | [BIDDING_API.md](BIDDING_API.md) |
| Test, simulation and benchmark results | [AUCTION_TEST_REPORT.md](AUCTION_TEST_REPORT.md) |
| Decisions | ADRs [0009](adr/0009-auction-engine-domain-module.md), [0010](adr/0010-engine-locking-and-idempotency.md), [0011](adr/0011-outbox-and-realtime-transport.md), [0012](adr/0012-utc-database-sessions.md) |

## Module layout

`apps/api/src/modules/auction-engine/` is one domain module of the modular monolith:

```
domain/          pure and deterministic; no I/O, clock or framework
  money.ts         exact minor-unit parsing and validation (bigint only)
  increments.ts    BidIncrementService: bands, next minimum, ladder membership
  rules.ts         versioned rule policies, opening bid, locked-after-bidding fields
  validation.ts    BidValidationService: amount checks, cutoff (server clock)
  resolution.ts    ProxyResolutionService: one-step competition resolution
  exposure.ts      BidderLimitService: commitment and limit checks
  reserve.ts       ReservePriceService: met/not met, close decision, public indicator
  eligibility.ts   approval/suspension → eligibility (from package 02 registrations)
  state-machine.ts AuctionStateService / LotStateService: transitions and permissions
  lot-engine.ts    the lot aggregate: one command → plan (bids, instructions, events, award)
infrastructure/  PostgreSQL: lock functions, persistence of a plan, UUIDv7, error classification
application/     CommandProcessor (idempotency, transaction, retries, backpressure),
                 AuctionEngineService (commands), RulesService, EngineQueries, invariants, metrics
events/          OutboxDispatcher (transactional outbox) and RealtimeHub (LISTEN/NOTIFY → SSE)
api/             controllers: public, bidder, staff and platform health; DTO validation; rate limit
```

The domain layer knows nothing about HTTP, WebSockets, payments, e-mail, storage or video. One command runs as follows:

1. The controller authenticates the caller and resolves public references (house slug, auction slug, lot number) to internal ids.
2. `CommandProcessor.run` opens one transaction, establishes idempotency and takes the locks.
3. It loads an authoritative `LotSnapshot`.
4. `LotEngine` runs exactly one command against the snapshot and returns a plan.
5. `persistLotResult` writes the plan atomically, including the events and outbox rows.
6. The transaction commits, and only then is the result returned.

## Database entities

The schema is in migrations `20261130160000_phase03_execution_states`, `20261130160100_phase03_auction_engine` and `20261130160200_phase03_prisma_constraint_names`. All are additive: no existing row is changed.

| Requested logical entity | Table | Notes |
|---|---|---|
| AuctionBiddingRules + AuctionRuleVersion | `auction_rule_version` | One immutable row per version. The active version is `auction_execution.rule_version_id`. |
| BidIncrementSchedule / BidIncrementBand | `bid_increment_schedule`, `bid_increment_band` | Immutable. A deferred trigger checks contiguity at commit. |
| LotBiddingState | `lot_bidding_state` | The hot row and lot lock target. `lot.status` stays the single authoritative lot state and only changes while this row is locked. |
| (auction execution) | `auction_execution` | Sequences and state version of auction-level events. `auction.run_state` stays authoritative. |
| BidCommand + IdempotencyRecord + BidRejection | `auction_command` | Exactly one row per (actor, auction, key) holds the committed outcome, accepted or rejected. |
| Bid | `bid` | Append-only. The only permitted update is a one-time `voided_by_correction_id`, enforced by a trigger. |
| ProxyInstruction | `proxy_instruction`, `proxy_instruction_history` | `max_minor` is confidential. A partial unique index allows one ACTIVE instruction per bidder and lot. |
| BidderApproval | `bidder_registration` (package 02) | Adds `per_lot_limit_minor`. `bidding_limit_minor` is the aggregate limit. |
| BidderExposure | `bidder_exposure` | Lock row per (auction, bidder). Commitments are computed from the authoritative tables. |
| AuctionEvent | `auction_event` | Append-only. Has `sequence` (all events) and `public_sequence` (public only), both contiguous per lot or per auction. |
| TransactionalOutbox | `outbox_message` | One row per event, written in the same transaction. |
| AuctionAward | `auction_award` | Partial unique index: at most one non-voided award per lot. Never created for historical auctions. |
| AdministrativeCorrection | `administrative_correction` | Append-only. Holds the previous and corrected state, the reason and the financial impact. |

**Database-level protections (reviewed SQL):**
- Every amount is `> 0` and every currency is ISO 4217. Rule policies are enumerated with CHECK constraints.
- `bid_bidder_chk`: only a FLOOR bid (package 04) may be anonymous. No fake bidder rows are ever created.
- Triggers make `auction_event`, `proxy_instruction_history`, `auction_rule_version`, the schedules and `administrative_correction` append-only. Bids and awards allow only the void transition.
- `find_forbid_historical` refuses execution, lot-state, bid, instruction, rule and award rows for imported external historical auctions.
- `auction.is_sandbox` marks simulator auctions. A CHECK keeps them from ever being published or historical, and `publicAuctionWhere` excludes them.

## Monetary representation

- **Storage and arithmetic:** `BIGINT` minor units plus the auction's ISO 4217 currency. Supported currencies are ILS, USD, EUR and GBP, all with exponent 2.
- **API:** minor units travel as base-10 strings (`"125000"` = ₪1,250.00).
- **Parsing:** `parsePositiveMinor` rejects non-strings, decimals (`PRECISION`), separators, signs (`NEGATIVE`), zero (`ZERO`), exponents and whitespace (`FORMAT`), and amounts above 10^15 minor units (`TOO_LARGE`).
  - That cap keeps every sum and `x + increment` far below the BIGINT limit (overflow protection).
- **Arithmetic:** done only with `bigint`. No JavaScript `number` ever holds money.
- **Currency:** the bid currency must equal the sale currency exactly. There is no conversion.
- **Web input:** major-unit text such as `1,250.50` is converted with the exact `parseDecimalToMinor` from `@find/contracts`. The server re-validates everything and never trusts amounts computed by the client.

## Integration boundaries

**Participation (package 02):**
- Eligibility is read from `bidder_registration` inside the command transaction, under a shared per-bidder lock.
- Decisions (approve, suspend, revoke, limits) and account deactivation take that lock exclusively, so they are ordered with in-flight bids.

**Catalogue (package 02):** catalogue edits cannot bypass the engine.
- Changing lot `status`, starting price or reserve takes the engine's locks.
- Status changes are refused once the engine runs (`USE_AUCTION_ENGINE`).
- Prices are refused after the first bid or instruction (`PRICING_LOCKED_AFTER_BIDDING_STARTED`).
- Cancelling the publication of a running sale is refused (`USE_AUCTION_ENGINE_CANCEL`).

**Settlement (package 06), via `AuctionSettlementBoundary`:**
- An award is created with status `AWAITING_SETTLEMENT`.
- No invoice, charge or transfer exists in package 03.
- A post-closure correction (`VOID_AWARD`) is recorded with `financial_impact = SETTLEMENT_REVIEW_REQUIRED` for the future settlement workflow; it never silently changes an obligation.

**Live auction studio (package 04):** the domain is prepared for it.
- `BidSource` already has FLOOR, TELEPHONE and INTEGRATION.
- `LotEngine.placeDirectBid` accepts any source.
- Lot commands (`OPEN`, `BEGIN_CLOSING`, `CLOSE`, `PASS`…) are the auctioneer's primitives.
- Absentee instructions are readable by authorised staff (`bidding.confidential`) through `GET /manage/.../engine`.

**Historical data (Phase 02.5):** imported auctions are refused at three levels:
- API (`HISTORICAL_AUCTION_NOT_BIDDABLE` before any command is recorded);
- domain (`ensureInitialized`, `openLot`);
- database (triggers).

Their results stay in `lot.sold_price_minor` / `result_status`; FIND awards live only in `auction_award`.

## Permissions (added to the package 02 matrix)

| Permission | Roles | Allows |
|---|---|---|
| `auction.operate` | OWNER, MANAGER, AUCTIONEER | Pre-bidding, start/pause/resume/complete; open/pause/resume/close/pass/withdraw lots |
| `auction.rules` | OWNER, MANAGER | New rules versions; increment schedules |
| `auction.correct` | OWNER, MANAGER | High risk: cancel auction or lot, reopen, corrections, selling below reserve |
| `bidding.confidential` | OWNER, MANAGER, AUCTIONEER | See maximums, reserves and leader identities in staff views and streams |

All of these are enforced server-side by the tenant guard (non-members get 404, missing permission gets 403) and again per command.

## Running it

```powershell
pnpm build:packages; pnpm db:migrate        # applies the three package-03 migrations (additive)
pnpm --filter @find/api build
pnpm sim scenario all                       # isolated simulator (TEST/SIM database only)
pnpm sim bench --bidders 200 --lots 10 --commands 4000 --concurrency 32 --processes 2
pnpm --filter @find/api outbox:worker       # optional separate outbox worker process
```

The configuration variables are documented in `.env.example`: `ENGINE_*`, `DATABASE_POOL_MAX` and `SIM_DATABASE_URL`.

## Known limitations

- **Rate limiting:** the per-actor bid-command limit is held in memory per API instance. A shared (Redis) limiter is a production item.
- **Exposure policy:** `MAX_COMMITMENT` is the only aggregate policy. `LEADING_ONLY` was rejected because automatic bids could raise exposure without the bidder's lock.
- **Corrections:** `VOID_BID` recomputes from the remaining valid bids and reactivates instructions exhausted at or after the voided bid. It does not replay history from scratch. Corrections that would push an affected bidder over the aggregate limit are refused.
- **Reopening:** only UNSOLD lots can be reopened, and bidding continues from the standing price. Ended instructions are not reactivated.
- **Live sales:** at most one lot can be open at a time (enforced). Timed-sale scheduling and anti-sniping are package 05.
- **Realtime:** this is server-sent events (one-way). Commands use HTTP. A WebSocket transport can be added in package 04 if it is needed.
- **Benchmarks:** these are local, single-machine measurements; see the test report. They are no statement of production capacity.

## Production readiness (open items)

- A load test against the target managed PostgreSQL in its real network.
- Shared rate limiting.
- Metrics export to a monitoring system, and alerting on outbox backlog or failures.
- A backup/restore rehearsal including the outbox.
- A security review of the staff endpoints.
- Legal review of the bidding terms (tie rule, reserve disclosure, cancellation policy).
- MFA for staff with `auction.correct`.
- Idempotency-record retention job: records are kept indefinitely in package 03.
- Removal of the in-process outbox in favour of the separate worker.
