# Auction engine — test, simulation and benchmark report (package 03)

All numbers are **measured** on 2026-11-30. Nothing is estimated. Raw outputs are in the git-ignored `.local/`:
- `.local/engine-concurrency-report.json`;
- `.local/sim/bench-*.json`;
- `.local/p3-final*.log`.

## Environment

| Item | Value |
|---|---|
| Machine | Intel Core i7-6700 @ 3.40 GHz (8 logical cores), 34 GB RAM, Windows 11 (10.0.22000) |
| Runtime | Node 22.12.0, pnpm 10, Prisma 7.10.1 (pg driver adapter) |
| Database | PostgreSQL 17.6 (x86_64-windows), project-local cluster on the **same machine** (loopback, port 5433), database `find_test` |
| Network | Loopback only (no real network latency) |
| Process configuration | API services in-process; pool 20 connections and ≤ 18 concurrent engine transactions per process in the concurrency suite and benchmarks; outbox dispatcher in-process (benchmarks) or driven manually (tests) |

## Quality gates (final runs)

| Check | Result |
|---|---|
| `pnpm lint` | ✅ 0 errors. 1 warning, pre-existing (`<img>` in the house page). |
| `pnpm typecheck` | ✅ all workspaces |
| `pnpm test` (unit) | ✅ **180 passed**: contracts 14, ui 7, web 19, api 140 (including **53 engine domain tests**) |
| `pnpm test:integration` (real PostgreSQL) | ✅ **132 passed**, 1 skipped (the placeholder suite that reports only when no test DB is configured), 12 files |
| `pnpm build` | ✅ all packages and apps |
| `pnpm test:e2e` | ⚠️ **32 passed, 1 failed, 1 skipped.** The failure is the package-02 owner dashboard on a 390 px viewport (document 548 px wide; see "Known issues"). Because of it, the dependent `workflow` project was skipped in that run. The skipped test is the keyboard test, which runs on desktop only by design. |
| `playwright --project=workflow` (same build, separate run) | ✅ **1 passed**. This is the full package-02 workflow plus the package-03 browser bid (open lot → bid → confirm → accepted → leading → refused `ALREADY_LEADING`). |
| OpenAPI | Regenerated: `docs/api/openapi.json` (90 paths, 20 of them engine paths) |

## Unit tests: pure domain (`apps/api/src/modules/auction-engine/domain/domain.test.ts`, 53 tests)

**Money:**
- exact minor-unit parsing;
- rejects precision, zero, negative, format and overflow;
- exact currency match.

**Increments:**
- inclusive lower and exclusive upper boundaries at every band edge;
- gap, overlap and non-positive increments rejected, and the open-ended last band;
- ladder membership across band boundaries, checked against brute force for every amount 90…3000;
- `ceilToLadder`;
- package-02 table import.

**Opening price:**
- a first bid equal to the opening is accepted;
- below the opening is rejected;
- jump policy;
- a zero opening falls back to the first increment.

**Direct bidding:**
- valid bid;
- below the minimum;
- off-increment (REJECT and ACCEPT);
- per-bid cap;
- the leader cannot outbid itself;
- after closing;
- paused, queued and pre-bidding phase matrix;
- stale amounts.

**Proxy bidding:**
- a single maximum stays at the opening;
- two, three and four competing maximums;
- equal maximums (earlier wins);
- a maximum below the minimum;
- raising one's own maximum (no price change, no public event);
- priority moves with a raise;
- a direct bid against a maximum, equal to it, and above it;
- a maximum at a band boundary;
- an unaligned maximum (REJECT/ACCEPT, capped);
- no self-competition;
- cancellation rules;
- a suspended owner's instruction stops while their bids stand.

**Property tests:**
- 800 random command sequences: price never decreases, never exceeds the leader's authorisation, and stays on the ladder; no losing instruction above the price; sequences increase.
- 3,000 random two-maximum cases agree with an independent ladder walk.

**Absentee bidding:**
- before the cutoff, exactly at the cutoff (rejected) and after it;
- AT_OPEN instructions stay private and are resolved exactly once at OPEN (a second OPEN is rejected);
- equal advance bids;
- a lone FIXED bid;
- updates and cancellation before open;
- absentee bids disabled.

**Reserve:**
- met and not met;
- the public indicator never contains the amount; HIDDEN visibility;
- closing below the reserve gives RESERVE_NOT_MET with no award;
- the engine never raises the price to the reserve;
- the override decision.

**Limits:**
- eligibility matrix (approved, pending, suspended, revoked, unregistered, not required, unverified, deactivated);
- per-lot and aggregate limits;
- commitment is the max, not the sum.

**State machine:**
- open → pause → resume → closing → close;
- pass, reopen and never reopening a SOLD lot;
- withdraw closes instructions;
- invalid transitions;
- closing with no bids.

**Corrections and rules:**
- voiding the leading bid restores the previous state and reactivates the maximum;
- prohibited versus permitted rule changes after bidding started.

## Integration tests over HTTP (`test/engine.int.test.ts`, 18 tests, real PostgreSQL)

**Engine setup and rules:**
- bids refused before the engine is initialised (recorded rejection);
- rules versioning by the owner (the auctioneer gets 403);
- a schedule gap gives 400 with the precise issue;
- public rules contain no confidential fields.

**Advance bidding and eligibility:**
- advance direct and maximum bids; the maximum never appears in snapshots, history or events;
- pending, suspended, revoked and unregistered bidders are rejected with the correct codes;
- a LIVE sale allows only one open lot.

**Direct bid validation:** off-increment, precision, zero, negative, currency, too low (the response carries the next minimum and never the competing maximum), automatic answer, stale state, outbidding a maximum.

**Idempotency:**
- an identical retry replays (same command id, `Idempotent-Replayed` header, one bid);
- a different amount with the same key gives `IDEMPOTENCY_CONFLICT`;
- lookup by key is scoped to the actor.

**Privacy and permissions:**
- the bidder's private status;
- public history and events with no identities or maximums, and contiguous public sequences;
- READ_ONLY staff get 403, staff of another house 404, a bidder on staff routes 404;
- REOPEN needs `auction.correct`;
- confidential staff views require the permission.

**Closing and reserve:**
- CLOSE creates exactly one award; a replayed CLOSE returns the stored result; a second CLOSE is `INVALID_STATE_TRANSITION`;
- a bid after close is `LOT_CLOSED`; a SOLD lot is never reopened;
- reserve: NOT_MET indicator → RESERVE_NOT_MET close with no award → REOPEN → an override needs `auction.correct`, a reason and the rules policy → SOLD with override flag and a correction record.

**Locks, pause and limits:**
- rules locked after bidding started, and a reason is required;
- catalogue status and price edits are refused, and so is cancelling the publication of a running sale;
- auction PAUSE → `AUCTION_PAUSED` → RESUME; PASS; WITHDRAW;
- per-lot limit (via the approval decision) and aggregate limit (exposure 100000 of 100000).

**Corrections and the database:**
- VOID_BID is permission-checked and audited, and recomputes the lot;
- VOID_AWARD is flagged `SETTLEMENT_REVIEW_REQUIRED`;
- the database refuses to delete or edit bids and events.

**Outbox, history and final state:**
- the outbox delivers every event; staff see private payloads only with permission;
- **historical auctions** reject every bid type, every engine command and rule changes; no engine row is created; the sold price is unchanged and still public; the database trigger refuses engine rows;
- every invariant holds at the end.

## Real PostgreSQL concurrency (`test/engine-concurrency.int.test.ts`, 10 tests)

Commands go through `AuctionEngineService`, the same code path the HTTP controllers use. Several tests run on **two independent backend instances** (separate pools, gates and caches).

**Invariants checked with SQL after every scenario:**
- every bid belongs to an accepted command, with no duplicate sequence;
- the lot state equals the highest valid bid and its bidder, and `bid_count` matches;
- event and public sequences are contiguous, and outbox rows equal events;
- bid amounts never decrease;
- no bid after closure;
- no automatic bid above its maximum;
- no non-leading instruction above the price;
- awards match the closed state, at most one per lot;
- every limited bidder's exposure ≤ limit;
- no command left PENDING.

| Scenario | Commands | Accepted | Business rejections | Failed | Duration |
|---|---|---|---|---|---|
| 10 bidders, same lot (bid next minimum, ≤3 attempts) | 25 | 4 | BID_TOO_LOW 21 | 0 | 1.0 s |
| 50 bidders, same lot | 145 | 4 | BID_TOO_LOW 141 | 0 | 2.9 s |
| 100 bidders, same lot | 297 | 3 | BID_TOO_LOW 294 | 0 | 4.5 s |
| 500 concurrent mixed commands, 5 lots, 100 bidders, 2 instances | 500 | 22 (27 bids incl. automatic) | BID_TOO_LOW 430, INVALID_AMOUNT 40, ALREADY_LEADING 8 | 0 | 7.8 s |
| 50 competing maximum bids, one lot | 50 | 10 (19 bids) | BID_TOO_LOW 40 | 0 | 1.0 s |
| 1 bidder, 20 lots at once, aggregate limit = 4 maximums | 20 | **4** | BIDDING_LIMIT_EXCEEDED **16** | 0 | 0.3 s |
| 25 simultaneous duplicates of one command (2 instances) | **1** stored | 1 (24 replays) | — | 0 | 0.1 s |
| 60 bidders + CLOSE mid-stream | 88 | 1 | LOT_CLOSED 59, BID_TOO_LOW 28 | 0 | 1.4 s |
| 60 bidders on 3 lots + auction PAUSE mid-stream (PAUSE via the other instance) | 74 | 3 | **AUCTION_PAUSED 58**, BID_TOO_LOW 13 | 0 | 1.0 s |
| 40 bidders vs a maximum whose owner is suspended mid-stream | 152 | 5 (6 bids) | BID_TOO_LOW 146, BIDDER_SUSPENDED 1 | 0 | 2.2 s |

**How to read the low acceptance counts:** every bidder reads the snapshot and bids the *same* next minimum, so exactly one bid per round can win and the others are legitimately `BID_TOO_LOW`. Every accepted bid is exactly one increment above the previous one (asserted).

**Additional assertions:**
- the 50-maximum scenario: leader = highest maximum (earliest on ties); price = runner-up + one increment (capped), computed from the stored instructions; only the winner's instruction remains ACTIVE;
- no accepted bid's command completed after the CLOSE or PAUSE command;
- no bid, automatic or direct, of the suspended bidder committed after the suspension.

**Findings during testing that changed the design:**
1. **Writer starvation.** With row-level `FOR SHARE` on the auction row, the PAUSE committed only after all bidding stopped: **1** `AUCTION_PAUSED` rejection in this scenario. Switching to fair advisory locks raised that to **58** (ADR 0010).
2. **Stale joined reads.** Under READ COMMITTED, joined columns of a `FOR UPDATE` statement that waited are stale. Locking and reading were split before any test could pass on luck (CONCURRENCY_STRATEGY.md §3).

## Recovery and failure tests (`test/engine-recovery.int.test.ts`, 8 tests)

| Failure | Demonstrated behaviour |
|---|---|
| Database rollback / process dies **before commit** (failure injected into the outbox insert) | No bid, event, outbox row or idempotency record. The same key is processed normally on retry. |
| Temporary database failure (another session holds the lot lock past `lock_timeout`) | Exactly 3 attempts (2 retries), then `TEMPORARY_FAILURE`, nothing stored. After release the retry succeeds. |
| Lost HTTP response / **process restart after commit** | A brand-new instance replays the identical committed result (same command id). Lookup by key works. One bid stored. |
| Outbox worker crash | A leased batch is not taken by others while the lease is valid. After lease expiry it is re-delivered in order. The crashed worker's late acknowledgement has no effect. All rows end DELIVERED. |
| Event delivery interruption | The publisher fails → PENDING, `attempts` 1, backoff in the future, error recorded. Not due → nothing dispatched. Due → delivered. |
| Out-of-order arrival / concurrent workers | A later message of a lot is never claimed while an earlier one is leased elsewhere |
| Duplicate event delivery | The realtime hub drops repeated event ids. Clients also dedupe by sequence (web unit tests). |
| Cross-instance distribution | An event committed and published on instance A is received by instance B's LISTEN subscribers |
| SSE disconnect/reconnect, snapshot recovery | The HTTP stream sends `auction-event` with opaque ids and no private data. Snapshot `sequence` + `events?after=1` returns exactly the missed events. |
| Stale frontend state | `STALE_STATE` via `expectedStateVersion`; `BID_TOO_LOW` with the current next minimum. Client `newerSnapshot` never lets older state win (unit test). |

## Simulator (`pnpm sim scenario all`, isolated sandbox auctions in the test database)

| Scenario | Result |
|---|---|
| proxy-war (30 maximums) | 4 accepted / 25 BID_TOO_LOW / 1 INVALID_AMOUNT; price 900.00, 7 bids; invariants ✓; event replay = state ✓ |
| absentee (AT_OPEN, 10 advance bids) | 10 accepted; price null before open; OPEN accepted; second OPEN `INVALID_STATE_TRANSITION`; price 375.00 after open; invariants ✓; replay ✓ |
| duplicates (40 identical) | 1 distinct command id, 1 bid stored; same key with another amount → `IDEMPOTENCY_CONFLICT` |
| close-race / pause-race | No accepted bid after the close/pause; invariants ✓ |
| lost-response | The client timed out; the server committed; lookup = ACCEPTED; the retry replayed; 1 bid stored |
| worker-crash | 19 messages claimed by the "crashed" worker; 0 delivered while leased; 19 re-delivered after lease expiry; 0 undelivered |

## Benchmarks (`pnpm sim bench`)

**Methodology:**
- Each run creates a fresh sandbox auction: 10 TIMED lots, all open, 200 approved bidders, starting price 100.00, default increment schedule.
- Each client task loops: read the lot snapshot → submit one command. 70% are direct bids at the next minimum; 30% are maximum bids at next minimum + 0…7 × 2,500.
- Several client tasks per process (`concurrency`); `processes` > 1 forks independent OS processes (separate pools, gates and caches) against the same database.
- Latency is measured client-side around the command call: command processing including queueing, transaction and commit. It is **not** browser event-delivery latency.
- Outbox dispatch latency is `delivered_at − created_at` per message (database clock), with the dispatcher running in the main process.
- Invariants are verified after every run.

| Concurrency × processes | Commands | Accepted | Rejections (all business) | Failures | Wall | Commands/s | Accepted/s | Latency p50 / p95 / p99 (ms) | Tx p50 / p95 / p99 (ms)* | Lock wait p50 / p95 (ms)* | Retries | Outbox lag p50 / p95 / p99 (ms) | CPU s per process | RSS MB per process | Invariants |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 8 × 1 | 2,000 | 1,076 | BID_TOO_LOW 565, INVALID_AMOUNT 351, ALREADY_LEADING 8 | 0 | 35.5 s | 56 | 30 | 121 / 201 / 278 | 120 / 200 / 277 | 5 / 10 | 0 | 62 / 102 / 126 | 36.4 | 306 | ✓ |
| 32 × 1 | 4,000 | 1,076 | BID_TOO_LOW 2,481, INVALID_AMOUNT 433, ALREADY_LEADING 10 | 0 | 67.1 s | 60 | 16 | 474 / 698 / 894 | 277 / 476 / 625 | 11 / 18 | 0 | 141 / 223 / 281 | 63.8 | 292 | ✓ |
| 16 × 2 | 4,000 | 1,326 | BID_TOO_LOW 2,174, INVALID_AMOUNT 489, ALREADY_LEADING 11 | 0 | 48.2 s | 83 | 28 | 237 / 463 / 640 | 242 / 493 / 640 | 8 / 16 | 0 | 94 / 175 / 239 | 33.6 + 34.0 | 386, 323 | ✓ |
| 16 × 3 | 6,000 | 1,719 | BID_TOO_LOW 3,672, INVALID_AMOUNT 585, ALREADY_LEADING 24 | 0 | 50.6 s | 119 | 34 | 214 / 557 / 985 | 235 / 556 / 985 | 7 / 17 | 0 | 80 / 164 / 213 | 33.9 + 31.7 + 32.9 | 293, 241, 238 | ✓ |

\* Transaction and lock-wait figures come from process 0's in-process metrics.

- **"Lock wait"** is the time to insert the idempotency record, which includes waiting for duplicates. Row and advisory lock waits inside the transaction are part of "Tx".
- **INVALID_AMOUNT rejections** are generated on purpose by the workload: maximums off the increment ladder above 500.00. They are legitimate rejections.
- **Server CPU** of PostgreSQL was not measured separately.

### Bottleneck analysis

- **The Node.js process is CPU-bound.** CPU seconds ≈ wall seconds per process. Each command costs about 15–20 ms of CPU in Node, including the benchmark client's own snapshot read before every command. That cost is mostly the Prisma query layer for about 20 round trips per command.
- **The database is not the bottleneck at this scale.** Idempotency lock waits stay at 5–11 ms p50, there were no deadlocks, and 0 retries were needed in any run.
- **Throughput scales with processes:** 56–60 commands/s for one process, 83 for two, 119 for three. Extra in-process concurrency raises latency but not throughput.
- **Optimisation applied:** two round trips merged (transaction timeouts set in one `set_config` call; registration and account read in one query). Correctness was unaffected; the full suites were re-run.
- **Further options, not done:**
  - raw-SQL batching of the event and outbox inserts;
  - a single CTE for the read phase;
  - several API processes behind a load balancer;
  - moving the outbox dispatcher to the separate worker.

These are **local single-machine figures** with the database on the same host. They are **not** a production capacity statement. Production sizing needs a load test against the target managed PostgreSQL, over its real network, with separate client machines.

## Historical data protection: verified

- Integration test: every bid type and every engine command on an imported historical auction → `409 HISTORICAL_AUCTION_NOT_BIDDABLE`. No `auction_command`, `auction_execution`, `lot_bidding_state`, `bid`, `proxy_instruction`, `auction_award` or `auction_event` rows exist for it.
- The lot stays SOLD with its published sold price, which is still public.
- The database triggers refuse engine rows for historical auctions (asserted by a direct insert).
- No fictional marketplace records were created. Test and simulation data live only in `t-`, `e2e-` and `sim-` houses of the test database. The shared cleanup (`src/testing/test-data-cleanup.ts`) removes them and refuses databases without "test" in the name.
- The development database (Neon) was **not touched**: no migration was applied there and no command was run against it.

## Known issues found or left

- **Pre-existing, not changed:** the package-02 owner dashboard overflows horizontally at 390 px (document 548 px). The table's own scroll wrapper works (312 px client width); another dashboard element is wider than the viewport. Recommended fix in package-02 scope: find the element and constrain it. This e2e test fails because of it, and Playwright then skips the dependent workflow project in a full run.
- **Fixed during this phase (pre-existing):**
  - The historical-import config unit test expected only Tiferet to be authorised, while the committed config also authorises Genazym.
  - A historical-import integration assertion forbade the documented public `soldPrice`.
  - The workflow e2e clicked the first "הרשמה" link on the page instead of the invitation's own register link.
  - Test suites did not clean up each other's data in the shared test database.
  - The UTC/time-zone bug in the database adapter (ADR 0012).
