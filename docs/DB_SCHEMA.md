# Database schema (package 01)

- **Source of truth:** [`packages/db/prisma/schema.prisma`](../packages/db/prisma/schema.prisma) plus the SQL migrations in [`packages/db/prisma/migrations/`](../packages/db/prisma/migrations/). The migrations include the hand-written CHECK constraints.
- **Conventions:** PostgreSQL. snake_case tables and columns. UUIDv7 primary keys. `TIMESTAMPTZ(3)` timestamps in UTC.

```
auction_house 1───* auction 1───* lot 1───* lot_image
      │                ▲  (auction_id, house_id)   ▲ (lot_id, house_id)
      └── house_id ────┴───────────────────────────┘
category 1───* lot (optional)
```

## Enums

| Type | Values | Notes |
|---|---|---|
| `publication_status` | `DRAFT`, `PUBLISHED` | Houses and lots. Only `PUBLISHED` is ever public. |
| `auction_status` | `DRAFT`, `PUBLISHED`, `OPEN`, `PAUSED`, `CLOSED`, `CANCELLED` | Public: `PUBLISHED`, `OPEN`, `PAUSED`, `CLOSED`. |
| `auction_format` | `LIVE`, `TIMED` | |
| `lot_status` | `QUEUED`, `OPEN`, `PAUSED`, `SOLD`, `UNSOLD`, `WITHDRAWN` | Transitions belong to the future bidding module. |

## Tables

### `auction_house` (tenant)

| Column | Type | Constraints |
|---|---|---|
| id | uuid | PK, UUIDv7, internal |
| slug | varchar(80) | **unique**, CHECK kebab-case |
| name | varchar(160) | |
| description | text | null |
| city | varchar(120) | null |
| country_code | char(2) | null, CHECK `^[A-Z]{2}$` (ISO 3166-1) |
| timezone | varchar(64) | IANA name |
| website_url | varchar(300) | null |
| publication_status | publication_status | default `DRAFT` |
| created_at / updated_at | timestamptz(3) | |

Index: `(publication_status, name)`.

### `category` (platform taxonomy, not tenant-owned)

| Column | Type | Constraints |
|---|---|---|
| id | uuid | PK |
| slug | varchar(80) | **unique**, CHECK kebab-case |
| name_he / name_en | varchar(120) | |
| sort_order | int | default 0 |

### `auction`

| Column | Type | Constraints |
|---|---|---|
| id | uuid | PK |
| house_id | uuid | FK → `auction_house.id` (RESTRICT) |
| slug | varchar(80) | **unique per house** `(house_id, slug)`, CHECK kebab-case |
| title / description | varchar(200) / text | |
| format | auction_format | |
| status | auction_status | default `DRAFT` |
| starts_at | timestamptz(3) | UTC |
| ends_at | timestamptz(3) | null. CHECK `> starts_at`. CHECK required when `format = TIMED` |
| timezone | varchar(64) | IANA display timezone |
| currency | char(3) | CHECK `^[A-Z]{3}$`. The single bidding currency of the sale |
| location | varchar(200) | null |

Unique `(id, house_id)` is the target of the composite FK from `lot`. Indexes: `(status, starts_at)`, `(house_id, starts_at)`.

### `lot`

| Column | Type | Constraints |
|---|---|---|
| id | uuid | PK |
| house_id | uuid | FK → `auction_house.id` |
| auction_id | uuid | **composite FK `(auction_id, house_id)` → `auction(id, house_id)`**: the auction must belong to the same house |
| lot_number | varchar(8) | **unique per auction**. CHECK `^[0-9]{1,6}[A-Z]{0,2}$` (e.g. `24`, `24A`) |
| sort_order | int | unique per auction, CHECK `>= 0` (catalogue order) |
| title / description | varchar(250) / text | |
| category_id | uuid | null, FK → `category.id` (SET NULL) |
| starting_price_minor | bigint | CHECK `>= 0`. Minor units of `auction.currency` |
| estimate_low_minor / estimate_high_minor | bigint | null. CHECK `low >= 0` and `low <= high` |
| status | lot_status | default `QUEUED` |
| publication_status | publication_status | default `DRAFT` |

Unique `(id, house_id)` is the target of the composite FK from `lot_image`. Indexes: `(house_id)`, `(category_id)`, `(publication_status, auction_id, sort_order)`.

### `lot_image`

| Column | Type | Constraints |
|---|---|---|
| id | uuid | PK |
| house_id | uuid | FK → `auction_house.id` |
| lot_id | uuid | **composite FK `(lot_id, house_id)` → `lot(id, house_id)`** (CASCADE on lot delete) |
| position | int | unique per lot, CHECK `>= 0`. 0 is the primary image |
| storage_key | varchar(300) | key relative to `MEDIA_BASE_URL`. CHECK: no leading `/`, no `..`, no scheme |
| width / height | int | CHECK `> 0` |
| alt_text | varchar(300) | null (falls back to the lot title) |

## Public visibility

A row is public only if **all** of these hold. The rule is defined once in `apps/api/src/modules/catalog/visibility.ts`.

| Entity | Rule |
|---|---|
| House | `publication_status = PUBLISHED` |
| Auction | `status ∈ {PUBLISHED, OPEN, PAUSED, CLOSED}` **and** its house is public |
| Lot | `publication_status = PUBLISHED` **and** its auction is public |

These rules also apply to counts (`lotCount`, `auctionCount`, category `lotCount`).

## Not in package 01

There are no bids, proxy maximums, reserves, users, memberships, bidder approvals, settlements or audit tables yet. They arrive with their packages.

## Search

Search uses case-insensitive `ILIKE` on `title`/`description` (wildcards escaped) plus an exact lot-number match. Per the architecture baseline, trigram indexes (`pg_trgm`) are added only after measurement.
