# Concurrency strategy (package 03)

PostgreSQL is the single source of truth. Correctness never depends on application memory, Redis or the order in which clients receive events. It holds with any number of API instances (tested with two independent instances and with two or three separate OS processes).

## 1. One command = one transaction (`CommandProcessor`)

```
validate shape (no DB)            amount string, currency, idempotency-key pattern → 400/422
acquire a gate slot               bounded per-instance concurrency + bounded queue → 503 TEMPORARY_FAILURE
BEGIN (READ COMMITTED)
  set_config(lock_timeout, statement_timeout)        (transaction-local)
  INSERT auction_command … ON CONFLICT DO NOTHING    ── lock 1: idempotency key
     └ conflict → wait for the other transaction, then return ITS committed outcome
  SAVEPOINT engine_command
  lock 2: auction           advisory xact lock, SHARED (EXCLUSIVE for auction transitions)
  read execution state + rules version              (new statement → fresh snapshot)
  lock 3: lot               lot_bidding_state FOR UPDATE (lazily created)
  read lot state, ACTIVE instructions                (new statement)
  lock 4: bidders           advisory xact locks, SHARED, ascending key
  read registrations/accounts → eligibility          (new statement)
  lock 5: exposure          bidder_exposure upsert (row lock), ascending bidder id
  compute commitment on other lots
  LotEngine (pure): validate → resolve → plan
  write instructions, bids, history, events, outbox, award, lot state, lot status
  ── business rejection anywhere above: ROLLBACK TO SAVEPOINT, outcome = REJECTED
  UPDATE auction_command SET outcome, response, completed_at
COMMIT
return the committed result          (never before COMMIT)
wake the outbox dispatcher           (outside the transaction)
```

- **Outside the transaction:** no external I/O (HTTP, e-mail, media, WebSocket/SSE, NOTIFY) happens inside a bid transaction. Publishing is done by the outbox after commit.
- **Timeouts:** lock timeout 5 s, statement timeout 10 s, transaction timeout 20 s (`ENGINE_*` variables).

## 2. Lock order (deadlock prevention)

Every command acquires locks **only in this order**:

| # | Lock | Mode | Taken by |
|---|---|---|---|
| 1 | `auction_command` unique key | insert | every command |
| 2 | auction (`pg_advisory_xact_lock[_shared](470301, hashtext(auction_id))`) | SHARED: bids, lot commands, corrections, catalogue edits of execution fields. EXCLUSIVE: auction transitions, LIVE lot OPEN/REOPEN, rules versions, lazy initialisation. | |
| 3 | `lot_bidding_state` row | FOR UPDATE; several lots in ascending `lot_id` | lot and bid commands, auction transitions with lot effects, catalogue edits |
| 4 | bidder (`pg_advisory_xact_lock_shared(470302, hashtext(user_id))`) | SHARED, ascending key | every command evaluating eligibility |
|   |   | EXCLUSIVE, single key | approval decisions / limits (participation), account deactivation |
| 5 | `bidder_exposure` rows | upsert (row lock), ascending `bidder_id` | the submitter of a bid/maximum, and affected bidders after REOPEN/corrections |

**Why there are no cycles:**
- Every lock is ordered by (#, key).
- The exclusive-bidder paths hold nothing else.
- Exposure rows are taken last, in sorted order.
- Rejected or failed commands release everything on rollback.

Deadlocks were never observed in any test run; the processor still retries `40P01` as a safety net.

**Why advisory locks for 2 and 4.** They sit in PostgreSQL's heavyweight lock manager, which queues fairly: a waiting EXCLUSIVE request blocks newer SHARED requests. Row-level `FOR SHARE` (the first implementation) lets new share lockers overtake a waiting `FOR UPDATE`. Under continuous bidding this starved the auctioneer's PAUSE, which was measured:

| Lock implementation | Rejected `AUCTION_PAUSED` after the PAUSE |
|---|---|
| Row-level `FOR SHARE` | 1 (the PAUSE committed only after all bidding stopped) |
| Advisory locks | 58 (the PAUSE took effect mid-stream) |

Hash collisions between two auctions or two bidders only cause extra serialisation, never incorrect results.

## 3. Lock-then-read (a READ COMMITTED subtlety)

When `SELECT … FOR UPDATE` waits for another transaction, PostgreSQL re-checks **only the locked row**. Columns read through a JOIN come from the statement's original snapshot.

So every lock is taken with a single-table statement, and state (`lot.status`, `auction.run_state`, registrations) is read by a **new** statement afterwards. That statement's fresh snapshot includes whatever the previous lock holder committed.

Without this, a bid that waited behind CLOSE or PAUSE could have read the stale OPEN state. Tested: no bid commits after a concurrent CLOSE, PAUSE or suspension.

## 4. Linearisation points

| Race | Serialised on | Guarantee (tested) |
|---|---|---|
| Two bids on one lot | lot row | One sequence, monotone prices, the second sees the first |
| Bid vs CLOSE | lot row | Committed order decides; no accepted bid after the close (`completed_at` check) |
| Bid vs auction PAUSE | auction advisory lock | No accepted bid commits after the PAUSE |
| Bid vs suspension/revocation/limit change | bidder advisory lock | No bid (or automatic bid) of the bidder commits after the change |
| Same bidder on many lots vs aggregate limit | exposure row | Σ commitment ≤ limit (20 parallel maximums on 20 lots → exactly 4 of 4 allowed) |
| Duplicate submissions of one command | idempotency unique index | One command row, one bid; every response carries the same command id |
| Two LIVE lots opened at once | auction advisory lock (exclusive) | At most one open lot |
| Catalogue price edit vs first bid | auction (shared) + lot row | The edit is refused once a bid or instruction exists |

**Per-lot monotonic sequences.** `lot_bidding_state.sequence`, `public_sequence` and `state_version` only grow, under the lot lock. Bids reference their event's sequence: unique per lot, `bid_lot_id_lot_sequence_key`.

## 5. Idempotency

- **Scope:** (actor, auction, idempotency key). Keys match `^[A-Za-z0-9._:-]{8,100}$`. The browser uses `web-<uuid>`, one key per user action, reused for every retry.
- **Stored:** the SHA-256 of the canonical payload (command type, lot, amounts/options), the committed outcome (ACCEPTED or REJECTED + code), the HTTP status and the full response, in `auction_command`.
- **Same key, same payload:** the original committed result comes back, with header `Idempotent-Replayed: true` and `replayed: true`. No new bid, no price change.
- **Same key, different payload:** `409 IDEMPOTENCY_CONFLICT`.
- **Simultaneous duplicates:** the second `INSERT … ON CONFLICT` waits for the first transaction, then returns its result (25 concurrent duplicates across two instances → one command, one bid).
- **Retry after a lost response, or after a process crash after commit:** returns the stored outcome. A brand-new instance answers it from the database. `GET /houses/{h}/auctions/{a}/commands/{key}` looks the outcome up explicitly.
- **Crash or failure before commit:** nothing is stored (the command row rolls back with everything else), so the retry is processed normally.
- **Not stored, retry allowed:** shape validation errors (400/422 before any transaction), rate limiting (429) and transient failures (503).
- **Operator commands:** CLOSE, OPEN, PAUSE and the rest use the same mechanism, so duplicate closing commands replay instead of double-closing.
- **Retention:** records are kept indefinitely in package 03; they double as the command audit. A retention job (for example 90 days for accepted commands, keeping those referenced by bids) is a production item.

## 6. Bounded retries and backpressure

**Transient errors** are retried at most 3 attempts in total, with jitter of 10–60 ms:
- SQLSTATE `40001` (serialization), `40P01` (deadlock), `55P03` (lock timeout), `57014` (statement timeout), connection loss;
- Prisma `P2034` / `P2028`.

Each attempt is a fresh transaction that re-reads and re-validates everything. After that the response is `503 TEMPORARY_FAILURE` with nothing persisted (tested by holding the lot lock from another session).

**Backpressure:**
- A per-instance gate allows `ENGINE_MAX_CONCURRENT_COMMANDS` (default pool − 2) transactions and `ENGINE_MAX_QUEUED_COMMANDS` waiters for at most `ENGINE_QUEUE_TIMEOUT_MS`. Beyond that: `503 TEMPORARY_FAILURE`.
- Per-actor bid-command rate limit: `ENGINE_BID_COMMANDS_PER_MINUTE` → `429 RATE_LIMITED`, applied before the command reaches the engine.
- The global per-IP throttler still applies.

## 7. Time

The engine uses the database clock (`now()` of the command transaction) for cutoffs and timestamps, never the client's or the API host's.

All PostgreSQL sessions are pinned to `TimeZone=UTC` (ADR 0012). The pg driver adapter writes JavaScript dates as UTC wall-clock time and ignores offsets when reading. With a non-UTC server time zone, Prisma-written instants and `now()` would disagree by the zone offset; this was found by the benchmark's outbox-lag measurement.
