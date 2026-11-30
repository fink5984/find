# ADR 0010 — Engine locking, idempotency and retries

- Status: Accepted (package 03)
- Date: 2026-11-30

## Context

Bids, closes, pauses, suspensions and limit checks race. Correctness must hold:
- across many API instances;
- without trusting memory or Redis;
- without starving operator commands;
- without double-processing retried requests.

## Decision

**One transaction per command, READ COMMITTED, fixed lock order:**
1. idempotency key (unique insert);
2. auction advisory lock (shared for lot/bid commands, exclusive for auction-level changes);
3. `lot_bidding_state` row `FOR UPDATE` (ascending ids);
4. bidder advisory locks (shared; exclusive for approval, limit and deactivation changes);
5. `bidder_exposure` rows (ascending).

**Advisory locks for 2 and 4.** The first implementation used row-level `FOR SHARE` for these. Under load that starved a waiting `FOR UPDATE`, and a PAUSE only took effect after bidding stopped (measured). Heavyweight advisory locks queue fairly.

**Lock with single-table statements; read state in the next statement.** Under READ COMMITTED, columns joined into a `FOR UPDATE` statement that had to wait are not re-read.

**Idempotency.** `auction_command`, unique on (actor, auction, key), stores the payload hash and the committed outcome, including business rejections. The row is inserted first, with `ON CONFLICT DO NOTHING`, so simultaneous duplicates wait and then replay. Business rejections roll back to a savepoint and are still recorded.

**Retries.** Transient database errors are retried at most 3 times in total, each attempt in a fresh transaction, then answered with 503 `TEMPORARY_FAILURE`.

**Backpressure.** A per-instance bounded gate.

## Consequences

- Throughput per lot is bounded by one transaction at a time on that lot. Different lots and auctions proceed in parallel.
- Hash collisions between advisory keys can add serialisation but never break correctness.
- Approval decisions and account deactivation now take the bidder lock (small change in participation and identity).
