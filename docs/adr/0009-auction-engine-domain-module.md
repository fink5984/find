# ADR 0009 — Auction engine as a domain module with a pure lot aggregate

- Status: Accepted (package 03)
- Date: 2026-11-30

## Context

Phase 03 needs a deterministic bidding engine. It will serve as the foundation for live auctions (package 04), timed auctions (package 05) and integrations. It must stay independent of HTTP, realtime transport, payments and storage, and run correctly across several API instances.

## Decision

- **Location.** A new module, `apps/api/src/modules/auction-engine`, inside the existing modular monolith. There are no new services or processes, except an optional outbox worker that uses the same code.
- **Pure core.** The rules are pure functions and one pure aggregate, `LotEngine`. It turns an authoritative lot snapshot plus one command into a plan: bids, instruction changes, history, events with sequences, an award and the new state. Application code loads the snapshot under locks and persists the plan in the same transaction. The core is unit-tested and property-tested without a database.
- **Proxy resolution in one step.** Winner = highest ceiling, earliest sequence on ties. Price = runner-up ceiling + one increment, capped at the winner's ceiling. At most two explanatory automatic bids are recorded. No increment-by-increment simulation.
- **State lives in the existing columns.** `auction.run_state` and `lot.status` stay the single authoritative execution states, with enum values added: PRE_BIDDING, CANCELLED, CLOSING. Engine tables hold prices, sequences, instructions, events and awards. `lot.status` changes only under the engine's lot lock.
- **Versioned, typed rules.** One immutable row per version; only a fixed, enumerated set of policies; no scripting.
- **Isolated simulation.** `auction.is_sandbox` marks simulator auctions. A database CHECK keeps them from ever being published, and the public visibility filter excludes them.

## Consequences

- Phase 04/05 call `AuctionEngineService`, or `LotEngine` through new application services, instead of re-implementing rules. Floor and telephone sources already exist in the domain.
- Catalogue edits of lot status and prices must use the engine's locks (implemented in the manage service).
- Event history is complete enough to replay every lot (`pnpm sim replay`), without full event sourcing.
