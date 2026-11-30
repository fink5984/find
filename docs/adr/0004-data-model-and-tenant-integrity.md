# ADR 0004 — Catalogue data model and tenant integrity

- Status: Accepted (package 01)
- Date: 2026-11-30

## Decision

- **Entities:** `AuctionHouse` (the tenant), `Auction`, `Lot`, `LotImage` and `Category` (platform taxonomy). Full details are in [DB_SCHEMA.md](../DB_SCHEMA.md).
- **Identifiers:** internal immutable **UUIDv7** primary keys, which are time-ordered and index-friendly. They never appear in public responses or URLs.
- **Public addressing:**
  - house `slug`, globally unique;
  - auction `slug`, unique **per house**;
  - lot `lotNumber`, unique **per auction** and stored upper-case, with suffixes like `24A`.
- **Tenant integrity in the database, not only in code.** Every tenant-owned row carries `house_id`:
  - `lot(auction_id, house_id)` has a composite FK to `auction(id, house_id)`;
  - `lot_image(lot_id, house_id)` has a composite FK to `lot(id, house_id)`.

  A lot therefore cannot be attached to another house's auction, nor an image to another house's lot. An integration test proves the database rejects it.
- **Two separate state fields:**
  - **Publication:** `publication_status` on houses and lots (`DRAFT`/`PUBLISHED`).
  - **Lifecycle:** auction `status` (`DRAFT`/`PUBLISHED`/`OPEN`/`PAUSED`/`CLOSED`/`CANCELLED`) and lot `status` (`QUEUED`…`WITHDRAWN`), as named in ARCHITECTURE.md. Transitions belong to the future bidding module; package 01 only reads them.
- **CHECK constraints** live in hand-reviewed migration SQL, because Prisma doesn't model them:
  - slug format, ISO currency and country codes;
  - lot-number format;
  - non-negative money and estimate ordering;
  - timed auctions must have an end, and the end must be after the start;
  - safe image storage keys.
- **No bidding tables** (bids, proxies, reserves) yet. Those belong to package 03.
- **Catalogue content** is stored in the language the house wrote it. Platform categories have Hebrew and English names. Content translation is a later concern.

## Consequences

- Future tenant-owned tables (staff memberships, bidder approvals, bids) must follow the same `(id, house_id)` composite-FK pattern.
- Global search sorts by price **within currency** (currency first), because amounts in different currencies aren't comparable.
