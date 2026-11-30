# Auction events, outbox and realtime (package 03)

## Event history

`auction_event` is the append-only, authoritative history of every state transition: triggers refuse UPDATE and DELETE. It is not a full event-sourcing store (the current state lives in the relational tables), but it is complete enough to audit and **replay** every lot. `pnpm sim replay` rebuilds price, leader, status, bid count and sequence from the events and compares them with `lot_bidding_state`.

| Column | Meaning |
|---|---|
| `id` | UUIDv7 (internal). Public consumers get the opaque id `lot:{lotNumber}:{publicSequence}` or `auction:{publicSequence}` instead. |
| `event_type`, `schema_version` (1) | See below |
| `auction_id`, `lot_id` (null for auction-level events), `house_id` | Scope |
| `sequence` | Contiguous per lot (or per auction for lot-less events): every event, public and private |
| `public_sequence` | Contiguous per lot/auction over **public** events only, so public clients can detect gaps without learning that private events exist |
| `state_version` | The lot's or auction's state version after the command. All events of one command share it. |
| `actor_user_id`, `subject_bidder_id` | Who acted; whose private event it is |
| `correlation_id` | HTTP request id |
| `causation_id` | `auction_command.id` |
| `occurred_at` | Database clock of the command transaction |
| `public_payload` | Sanitised: amounts already public, the lot's public view after the event. Never identities. |
| `private_payload` | Staff-only details: bidder ids, instruction ids, maximums, reasons |

## Event types

**Public lot events.** Each carries `payload.lot`: status, currentPrice, nextMinimumBid, bidCount, reserveStatus, outcome and hammerPrice after the event.
- `LotPreBiddingOpened`
- `LotOpened`, `LotPaused`, `LotResumed`
- `LotClosingStarted`
- `LotSold`
- `LotUnsold` (outcome UNSOLD or RESERVE_NOT_MET; RESERVE_NOT_MET is published as UNSOLD when reserve visibility is HIDDEN)
- `LotWithdrawn`, `LotCancelled`, `LotReopened`
- `BidAccepted` (direct, including FIXED absentee executions)
- `AutomaticBidAccepted`
- `LeadingBidderChanged` (anonymous publicly)
- `ReserveConditionChanged` (public only with `SHOW_MET`)
- `AdministrativeCorrectionRecorded`

**Private lot events** (staff with `bidding.confidential`; the subject bidder is notified only that "something changed"):
- `ProxyInstructionCreated`, `AbsenteeInstructionCreated`
- `ProxyInstructionUpdated`, `ProxyInstructionCancelled`
- `ProxyInstructionSuspended` (owner no longer eligible)
- `AwardCreated`
- `ReserveConditionChanged` (when HIDDEN)

**Public auction events:**
- `AuctionPreBiddingOpened`
- `AuctionStarted`, `AuctionPaused`, `AuctionResumed`
- `AuctionCompleted`, `AuctionCancelled`
- `BiddingRulesVersioned`

**Rejected commands are not events.** They are command records (`auction_command` with `status = REJECTED` and `rejection_code`), visible only to their actor through the idempotency lookup and to staff through the database. They are never broadcast to other bidders.

**Never in a public payload, stream, error or log:** maximums, reserve amounts, bidder identities or personal data, approval limits, staff notes. Tests assert this on responses, histories, events and SSE output.

## Transactional outbox

Every event is inserted together with an `outbox_message`, in the **same transaction** as the state change it describes. A rolled-back command therefore never produces a message (tested by injecting a failure into the outbox insert), and a committed one always has one (database invariant: outbox rows = events).

`OutboxDispatcher` (in the API process when `ENGINE_OUTBOX_ENABLED=true`, or as the separate worker `pnpm --filter @find/api outbox:worker`) works in three steps:

1. **Claim.** In a short transaction:
   - select due PENDING rows with `FOR UPDATE SKIP LOCKED`;
   - keep, per partition (`lot:{id}` / `auction:{id}`), only the contiguous run that starts at the partition's lowest pending sequence;
   - write a 30-second lease (`locked_by`, `locked_until`).

   Concurrent workers therefore never deliver lot events out of order: a later message waits while an earlier one is leased elsewhere (tested).
2. **Publish.** Outside any transaction, in (partition, sequence) order. The default publisher sends PostgreSQL `NOTIFY find_auction_events` with **event ids only**.
3. **Acknowledge.** Mark DELIVERED, but only rows still leased by this worker. A late acknowledgement from a worker whose lease expired has no effect (tested).

   On failure: `attempts + 1`, `next_attempt_at = now + min(2^attempts s, 300 s)`, `last_error`. After 10 attempts the row is FAILED, reported in `GET /admin/engine/health` and logged. A FAILED message no longer blocks its partition.

**Crash recovery.** A worker that dies after claiming leaves leased rows. When the lease expires another worker claims and publishes them again (tested in `engine-recovery` and `pnpm sim scenario worker-crash`). Delivery is **at least once**: duplicates are possible, losses are not, and exactly-once network delivery is not claimed. Consumers deduplicate by event id or by (scope, sequence).

## Realtime distribution

**Transport.** Every API instance runs a `RealtimeHub`:
- it LISTENs on `find_auction_events` through its own connection;
- loads the notified events in one query;
- drops event ids it has already seen;
- pushes them to its subscribers.

This gives cross-instance fan-out without Redis (tested: committed on instance A, received on instance B). Redis pub/sub can replace the transport later without touching the engine.

**Server-sent event streams** (one-way; commands always go over HTTP):

| Stream | Auth | Content |
|---|---|---|
| `GET /houses/{h}/auctions/{a}/stream` | public | `auction-event`: `PublicAuctionEventDto` of every lot and the auction. SSE `id:` = opaque event id. |
| `GET /houses/{h}/auctions/{a}/me/stream` | bidder session | `bidder-status`: `{ lotNumber, sequence, stateVersion }` when the caller's status may have changed (outbid, leading, won, instruction exhausted). No amounts; the client refetches `/me`. |
| `GET /manage/houses/{h}/auctions/{a}/engine/stream` | house member (`catalog.view`) | `staff-event`: public payload, plus the private payload only with `bidding.confidential` |

All streams send a `heartbeat` every 15 s. Subscriptions are validated server-side:
- the public stream contains public events only;
- the bidder stream contains only events whose private payload names the caller;
- the staff stream requires membership of the auction's house.

**Snapshot and recovery** (the stream is a notification, never the truth):
- `GET .../bidding` and `GET .../lots/{n}/bidding` return the authoritative snapshot with `sequence` (public) and `stateVersion`.
- `GET .../lots/{n}/events?after=N` (and `.../events?after=N` for auction-level events) return every public event after N, plus `latestSequence` and `hasMore`.

**Client algorithm** (`apps/web/src/lib/bidding-sync.ts`, unit-tested):
- apply an event only if `sequence == current + 1`;
- ignore `≤ current` (duplicates);
- on `> current + 1` (gap), fetch events after `current`, falling back to a fresh snapshot;
- on reconnect, refetch the snapshot;
- never let an older snapshot replace a newer one (`stateVersion`, then `sequence`);
- auction-level events trigger a snapshot refetch.

The client never decides winners from event order. When the stream is down, the panel shows "offline", refreshes the snapshot every 5 s, and keeps bids possible against the freshly fetched state.
