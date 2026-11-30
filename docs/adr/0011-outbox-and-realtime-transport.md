# ADR 0011 — Transactional outbox, PostgreSQL NOTIFY fan-out and server-sent events

- Status: Accepted (package 03)
- Date: 2026-11-30

## Context

Committed events must reach browsers and future consumers reliably, never for rolled-back work, and across API instances. The repository had no WebSocket or Redis infrastructure, and the rules discourage new dependencies without need.

## Decision

- **Outbox.** Every event has an outbox row written in the command's transaction. A dispatcher, either in-process or the separate `outbox:worker`, does the following:
  - claims rows with `FOR UPDATE SKIP LOCKED` and a lease, keeping per-lot order;
  - publishes outside the transaction;
  - acknowledges only rows it still holds;
  - retries failures with exponential backoff, marking a row FAILED after 10 attempts.

  Delivery is at least once, and consumers deduplicate.
- **Cross-instance fan-out** uses PostgreSQL `NOTIFY` (event ids only) and `LISTEN` in every API instance (`RealtimeHub`). This needs no new dependency: the `pg` driver is re-exported by `@find/db`.
- **Browser transport.** Server-sent events (`@nestjs/common` `@Sse`, no new dependency) for public, bidder-private and staff streams. Commands always use HTTP. Streams are notifications only; clients recover through snapshot and events-after-sequence endpoints and detect gaps by sequence.

## Consequences

- A WebSocket gateway (package 04 Live Studio, bidirectional) or Redis pub/sub can be added later as another publisher or transport without changing the engine.
- NOTIFY is not durable. A listener that is down misses notifications, and its clients recover from the snapshot. This is acceptable because streams are not the source of truth.
- The proxy streams SSE through the web app's same-origin route handler; it now forwards the client's abort signal.
