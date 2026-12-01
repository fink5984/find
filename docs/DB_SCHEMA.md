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

## Package 03 — auction engine tables

Migrations `20261130160000_phase03_execution_states`, `20261130160100_phase03_auction_engine` and `20261130160200_phase03_prisma_constraint_names` are additive and change no existing rows. They add:
- enum values: auction `run_state` PRE_BIDDING, CANCELLED; lot `status` PRE_BIDDING, CLOSING, CANCELLED;
- columns: `auction.is_sandbox` and `bidder_registration.per_lot_limit_minor`;
- tables: `bid_increment_schedule`, `bid_increment_band`, `auction_rule_version`, `auction_execution`, `auction_command`, `proxy_instruction`, `proxy_instruction_history`, `bid`, `lot_bidding_state`, `bidder_exposure`, `auction_event`, `outbox_message`, `administrative_correction` and `auction_award`.

All tenant rows use composite `(id, house_id)` foreign keys. CHECK constraints, partial unique indexes, append-only triggers and historical-auction guards live in the reviewed SQL. Entity-by-entity description: [AUCTION_ENGINE.md](AUCTION_ENGINE.md#database-entities).

## Phase 04.6 � buyer account, notifications, inquiries, broadcast usage

Migration `20261201120000_phase046_account_notifications` (additive only; no existing table or row changes).

| Table | Purpose | Keys / constraints |
|---|---|---|
| `favorite_lot` | A user's favourite lots (all devices) | PK (user_id, lot_id); FK user, lot (cascade); index lot_id, (user_id, created_at) |
| `house_follow` | Followed houses, `notify_new_auctions` | PK (user_id, house_id); FK cascade |
| `auction_reminder` | "Remind me" for an upcoming sale; `notified_at` set once by the job | PK (user_id, auction_id) |
| `saved_search` | Structured criteria (JSONB object), alerts, `last_checked_at` | CHECK name non-empty, criteria is an object; index (alerts_enabled, last_checked_at) |
| `notification` | In-app notification + email queue | UNIQUE (user_id, dedupe_key); index (user_id, created_at DESC), (email_status, email_next_at); CHECK email_status; FK house/auction/lot SET NULL |
| `notification_preference` | Per-type channels (JSONB), live sounds, marketing consent | PK user_id |
| `notification_cursor` | Durable projector positions per source | PK name |
| `lot_inquiry` | Buyer question about a lot; answer and status | composite FK (lot_id, house_id) → lot; CHECK status, message non-empty; index (house_id, status, created_at) |
| `broadcast_usage_sample` | Measured provider room samples (viewers, publisher, interval) | composite FK (broadcast_id, house_id) → broadcast_session; CHECK non-negative |

Applied: the local test database and, on 2026-12-01 with the owner's approval, the Neon development
database (`prisma migrate deploy`).

## Phase 04.7 — two-factor authentication

Migration `20261202090000_phase047_two_factor` (additive only).

| Change | Purpose |
|---|---|
| `app_user.two_factor_enabled` (boolean, default false) | Set by Better Auth after the first verified TOTP code |
| `auth_two_factor` (id, secret, backup_codes, user_id → app_user ON DELETE CASCADE, verified, failed_verification_count, locked_until) | TOTP secret and encrypted backup codes, managed only by the Better Auth two-factor plugin; never selected by application queries |

Platform setting `security.staffMfaRequired` (registry, default `false`): when on, house workspaces
and platform administration refuse staff accounts without two-factor (`403 MFA_REQUIRED`).

Applied: the local test database. **Not applied to Neon** — run `pnpm --filter @find/db migrate:deploy`
when approved; Railway applies it on the next deploy of `main`.