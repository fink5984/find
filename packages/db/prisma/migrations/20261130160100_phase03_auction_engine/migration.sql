-- Phase 03 — auction engine, part 2: authoritative bidding tables.
--
-- Hand-written and reviewed (docs/AUCTION_ENGINE.md, docs/CONCURRENCY_STRATEGY.md).
-- Purely additive: no existing row is modified or removed.
--
-- Conventions kept from earlier packages:
--  * money = BIGINT minor units + CHAR(3) ISO 4217 currency; bid amounts are > 0;
--  * every tenant-owned row carries house_id and references its parent through a composite
--    (id, house_id) foreign key;
--  * append-only history tables refuse UPDATE/DELETE through triggers. The only bypass is the
--    session setting find.maintenance_purge = 'on', used exclusively by the test-database
--    cleanup (never by the API).

-- ---------------------------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------------------------
CREATE TYPE "bid_type" AS ENUM ('DIRECT', 'AUTOMATIC');
CREATE TYPE "bid_source" AS ENUM ('ONLINE', 'ABSENTEE', 'PROXY', 'FLOOR', 'TELEPHONE', 'INTEGRATION');
CREATE TYPE "proxy_instruction_kind" AS ENUM ('MAXIMUM', 'FIXED');
CREATE TYPE "proxy_instruction_status" AS ENUM ('ACTIVE', 'EXHAUSTED', 'CANCELLED', 'WON', 'LOST', 'CLOSED');
CREATE TYPE "auction_command_status" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED');
CREATE TYPE "lot_outcome" AS ENUM ('SOLD', 'UNSOLD', 'RESERVE_NOT_MET', 'WITHDRAWN', 'CANCELLED');
CREATE TYPE "award_status" AS ENUM ('AWAITING_SETTLEMENT', 'VOIDED');
CREATE TYPE "outbox_status" AS ENUM ('PENDING', 'DELIVERED', 'FAILED');
CREATE TYPE "auction_event_visibility" AS ENUM ('PUBLIC', 'PRIVATE');

-- ---------------------------------------------------------------------------------------------
-- Existing tables: small additive columns
-- ---------------------------------------------------------------------------------------------
-- Sandbox auctions exist only for the isolated simulator / tests: never public, never
-- published, may be driven by the engine without publication.
ALTER TABLE "auction" ADD COLUMN "is_sandbox" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "auction" ADD CONSTRAINT "auction_sandbox_not_historical_chk" CHECK (NOT ("is_sandbox" AND "is_external_historical"));
ALTER TABLE "auction" ADD CONSTRAINT "auction_sandbox_not_public_chk" CHECK (NOT ("is_sandbox" AND "publication_status" IN ('PUBLISHED', 'SCHEDULED')));

-- Per-lot commitment limit for an approved bidder (the existing bidding_limit_minor is the
-- aggregate limit for the whole auction).
ALTER TABLE "bidder_registration" ADD COLUMN "per_lot_limit_minor" BIGINT;
ALTER TABLE "bidder_registration" ADD CONSTRAINT "bidder_registration_lot_limit_chk" CHECK ("per_lot_limit_minor" IS NULL OR "per_lot_limit_minor" > 0);
ALTER TABLE "bidder_registration_event" ADD COLUMN "per_lot_limit_minor" BIGINT;

-- ---------------------------------------------------------------------------------------------
-- Increment schedules (immutable once written; a change is a new schedule)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE "bid_increment_schedule" (
    "id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "bid_increment_schedule_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "bid_increment_schedule_id_house_id_key" ON "bid_increment_schedule"("id", "house_id");
CREATE INDEX "bid_increment_schedule_house_id_idx" ON "bid_increment_schedule"("house_id", "created_at");
ALTER TABLE "bid_increment_schedule" ADD CONSTRAINT "bid_increment_schedule_house_id_fkey" FOREIGN KEY ("house_id") REFERENCES "auction_house"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Band i covers [from_minor, to_minor): lower bound inclusive, upper bound exclusive; the last
-- band is open-ended (to_minor NULL). Contiguity (no gaps, no overlaps, starts at 0) is checked
-- at commit by a deferred constraint trigger below.
CREATE TABLE "bid_increment_band" (
    "id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "from_minor" BIGINT NOT NULL,
    "to_minor" BIGINT,
    "increment_minor" BIGINT NOT NULL,
    CONSTRAINT "bid_increment_band_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bid_increment_band_position_chk" CHECK ("position" >= 0),
    CONSTRAINT "bid_increment_band_from_chk" CHECK ("from_minor" >= 0),
    CONSTRAINT "bid_increment_band_to_chk" CHECK ("to_minor" IS NULL OR "to_minor" > "from_minor"),
    CONSTRAINT "bid_increment_band_increment_chk" CHECK ("increment_minor" > 0)
);
CREATE UNIQUE INDEX "bid_increment_band_schedule_id_position_key" ON "bid_increment_band"("schedule_id", "position");
CREATE UNIQUE INDEX "bid_increment_band_schedule_id_from_minor_key" ON "bid_increment_band"("schedule_id", "from_minor");
ALTER TABLE "bid_increment_band" ADD CONSTRAINT "bid_increment_band_schedule_fkey" FOREIGN KEY ("schedule_id", "house_id") REFERENCES "bid_increment_schedule"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------
-- Versioned bidding rules (one immutable row per version)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE "auction_rule_version" (
    "id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "auction_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "increment_schedule_id" UUID NOT NULL,
    "minimum_bid_minor" BIGINT NOT NULL DEFAULT 0,
    "max_bid_minor" BIGINT,
    "direct_bids_enabled" BOOLEAN NOT NULL DEFAULT true,
    "proxy_bids_enabled" BOOLEAN NOT NULL DEFAULT true,
    "absentee_bids_enabled" BOOLEAN NOT NULL DEFAULT true,
    "jump_bids_allowed" BOOLEAN NOT NULL DEFAULT true,
    "off_increment_policy" VARCHAR(20) NOT NULL DEFAULT 'REJECT',
    "advance_resolution" VARCHAR(20) NOT NULL DEFAULT 'IMMEDIATE',
    "pre_bid_cutoff_at" TIMESTAMPTZ(3),
    "proxy_reduction_policy" VARCHAR(20) NOT NULL DEFAULT 'DISALLOW',
    "proxy_cancellation_policy" VARCHAR(20) NOT NULL DEFAULT 'WHEN_NOT_LEADING',
    "reserve_visibility" VARCHAR(20) NOT NULL DEFAULT 'SHOW_MET',
    "approval_required" BOOLEAN NOT NULL DEFAULT true,
    "aggregate_limit_policy" VARCHAR(20) NOT NULL DEFAULT 'MAX_COMMITMENT',
    "default_per_lot_limit_minor" BIGINT,
    "reopen_policy" VARCHAR(20) NOT NULL DEFAULT 'UNSOLD_ONLY',
    "auctioneer_override_policy" VARCHAR(40) NOT NULL DEFAULT 'NONE',
    "tie_policy" VARCHAR(30) NOT NULL DEFAULT 'EARLIEST_SEQUENCE',
    "reason" VARCHAR(500),
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "auction_rule_version_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "auction_rule_version_version_chk" CHECK ("version" >= 1),
    CONSTRAINT "auction_rule_version_currency_chk" CHECK ("currency" ~ '^[A-Z]{3}$'),
    CONSTRAINT "auction_rule_version_min_chk" CHECK ("minimum_bid_minor" >= 0),
    CONSTRAINT "auction_rule_version_max_chk" CHECK ("max_bid_minor" IS NULL OR "max_bid_minor" > 0),
    CONSTRAINT "auction_rule_version_lot_limit_chk" CHECK ("default_per_lot_limit_minor" IS NULL OR "default_per_lot_limit_minor" > 0),
    CONSTRAINT "auction_rule_version_off_increment_chk" CHECK ("off_increment_policy" IN ('REJECT', 'ACCEPT')),
    CONSTRAINT "auction_rule_version_advance_chk" CHECK ("advance_resolution" IN ('IMMEDIATE', 'AT_OPEN')),
    CONSTRAINT "auction_rule_version_reduction_chk" CHECK ("proxy_reduction_policy" IN ('DISALLOW', 'ALLOW_ABOVE_PRICE')),
    CONSTRAINT "auction_rule_version_cancel_chk" CHECK ("proxy_cancellation_policy" IN ('DISALLOW', 'WHEN_NOT_LEADING')),
    CONSTRAINT "auction_rule_version_reserve_chk" CHECK ("reserve_visibility" IN ('HIDDEN', 'SHOW_MET')),
    CONSTRAINT "auction_rule_version_aggregate_chk" CHECK ("aggregate_limit_policy" IN ('NONE', 'MAX_COMMITMENT')),
    CONSTRAINT "auction_rule_version_reopen_chk" CHECK ("reopen_policy" IN ('DISALLOW', 'UNSOLD_ONLY')),
    CONSTRAINT "auction_rule_version_override_chk" CHECK ("auctioneer_override_policy" IN ('NONE', 'RESERVE_OVERRIDE_WITH_AUTHORIZATION')),
    CONSTRAINT "auction_rule_version_tie_chk" CHECK ("tie_policy" = 'EARLIEST_SEQUENCE')
);
CREATE UNIQUE INDEX "auction_rule_version_auction_id_version_key" ON "auction_rule_version"("auction_id", "version");
CREATE UNIQUE INDEX "auction_rule_version_id_house_id_key" ON "auction_rule_version"("id", "house_id");
ALTER TABLE "auction_rule_version" ADD CONSTRAINT "auction_rule_version_auction_fkey" FOREIGN KEY ("auction_id", "house_id") REFERENCES "auction"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "auction_rule_version" ADD CONSTRAINT "auction_rule_version_schedule_fkey" FOREIGN KEY ("increment_schedule_id", "house_id") REFERENCES "bid_increment_schedule"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------
-- Auction-level execution aggregate (lock target for auction transitions)
-- auction.run_state stays the single authoritative execution state; it is only ever changed
-- while this row is locked FOR UPDATE.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE "auction_execution" (
    "auction_id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "rule_version_id" UUID NOT NULL,
    "sequence" BIGINT NOT NULL DEFAULT 0,
    "public_sequence" BIGINT NOT NULL DEFAULT 0,
    "state_version" BIGINT NOT NULL DEFAULT 0,
    "bidding_started_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "auction_execution_pkey" PRIMARY KEY ("auction_id"),
    CONSTRAINT "auction_execution_seq_chk" CHECK ("sequence" >= "public_sequence" AND "public_sequence" >= 0 AND "state_version" >= 0)
);
CREATE UNIQUE INDEX "auction_execution_auction_id_house_id_key" ON "auction_execution"("auction_id", "house_id");
ALTER TABLE "auction_execution" ADD CONSTRAINT "auction_execution_auction_fkey" FOREIGN KEY ("auction_id", "house_id") REFERENCES "auction"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "auction_execution" ADD CONSTRAINT "auction_execution_rule_fkey" FOREIGN KEY ("rule_version_id", "house_id") REFERENCES "auction_rule_version"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------
-- Commands: idempotency record + command audit + business rejections (one row per command).
-- Logical entities BidCommand, IdempotencyRecord and BidRejection map to this table.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE "auction_command" (
    "id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "auction_id" UUID NOT NULL,
    "lot_id" UUID,
    "actor_user_id" UUID NOT NULL,
    "command_type" VARCHAR(40) NOT NULL,
    "idempotency_key" VARCHAR(100) NOT NULL,
    "payload_hash" CHAR(64) NOT NULL,
    "status" "auction_command_status" NOT NULL DEFAULT 'PENDING',
    "rejection_code" VARCHAR(60),
    "http_status" INTEGER,
    "response" JSONB,
    "correlation_id" VARCHAR(64),
    "received_at" TIMESTAMPTZ(3) NOT NULL,
    "completed_at" TIMESTAMPTZ(3),
    "duration_ms" INTEGER,
    CONSTRAINT "auction_command_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "auction_command_key_chk" CHECK ("idempotency_key" ~ '^[A-Za-z0-9._:-]{8,100}$'),
    CONSTRAINT "auction_command_rejection_chk" CHECK (("status" = 'REJECTED') = ("rejection_code" IS NOT NULL)),
    CONSTRAINT "auction_command_completed_chk" CHECK (("status" = 'PENDING') = ("completed_at" IS NULL))
);
-- Idempotency scope: (actor, auction, key).
CREATE UNIQUE INDEX "auction_command_actor_user_id_auction_id_idempotency_key_key" ON "auction_command"("actor_user_id", "auction_id", "idempotency_key");
CREATE INDEX "auction_command_lot_id_received_at_idx" ON "auction_command"("lot_id", "received_at");
CREATE INDEX "auction_command_auction_id_status_idx" ON "auction_command"("auction_id", "status", "received_at");
ALTER TABLE "auction_command" ADD CONSTRAINT "auction_command_auction_fkey" FOREIGN KEY ("auction_id", "house_id") REFERENCES "auction"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "auction_command" ADD CONSTRAINT "auction_command_lot_fkey" FOREIGN KEY ("lot_id", "house_id") REFERENCES "lot"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "auction_command" ADD CONSTRAINT "auction_command_actor_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------
-- Private maximum-bid instructions (CONFIDENTIAL max_minor) + history
-- ---------------------------------------------------------------------------------------------
CREATE TABLE "proxy_instruction" (
    "id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "auction_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "bidder_id" UUID NOT NULL,
    "kind" "proxy_instruction_kind" NOT NULL DEFAULT 'MAXIMUM',
    "source" "bid_source" NOT NULL,
    "max_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "status" "proxy_instruction_status" NOT NULL DEFAULT 'ACTIVE',
    "priority_sequence" BIGINT NOT NULL,
    "created_command_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "ended_sequence" BIGINT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "proxy_instruction_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "proxy_instruction_max_chk" CHECK ("max_minor" > 0),
    CONSTRAINT "proxy_instruction_currency_chk" CHECK ("currency" ~ '^[A-Z]{3}$'),
    CONSTRAINT "proxy_instruction_source_chk" CHECK ("source" IN ('ONLINE', 'ABSENTEE', 'TELEPHONE', 'INTEGRATION')),
    CONSTRAINT "proxy_instruction_ended_chk" CHECK (("status" = 'ACTIVE') = ("ended_sequence" IS NULL))
);
CREATE UNIQUE INDEX "proxy_instruction_id_house_id_key" ON "proxy_instruction"("id", "house_id");
-- At most one ACTIVE instruction per bidder and lot.
CREATE UNIQUE INDEX "proxy_instruction_one_active_key" ON "proxy_instruction"("lot_id", "bidder_id") WHERE "status" = 'ACTIVE';
CREATE INDEX "proxy_instruction_lot_id_status_idx" ON "proxy_instruction"("lot_id", "status");
CREATE INDEX "proxy_instruction_auction_bidder_idx" ON "proxy_instruction"("auction_id", "bidder_id", "status");
ALTER TABLE "proxy_instruction" ADD CONSTRAINT "proxy_instruction_lot_fkey" FOREIGN KEY ("lot_id", "house_id") REFERENCES "lot"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "proxy_instruction" ADD CONSTRAINT "proxy_instruction_auction_fkey" FOREIGN KEY ("auction_id", "house_id") REFERENCES "auction"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "proxy_instruction" ADD CONSTRAINT "proxy_instruction_bidder_fkey" FOREIGN KEY ("bidder_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "proxy_instruction" ADD CONSTRAINT "proxy_instruction_command_fkey" FOREIGN KEY ("created_command_id") REFERENCES "auction_command"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "proxy_instruction_history" (
    "id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "instruction_id" UUID NOT NULL,
    "action" VARCHAR(20) NOT NULL,
    "previous_max_minor" BIGINT,
    "new_max_minor" BIGINT,
    "status_after" "proxy_instruction_status" NOT NULL,
    "command_id" UUID,
    "lot_sequence" BIGINT NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "proxy_instruction_history_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "proxy_instruction_history_action_chk" CHECK ("action" IN ('CREATED', 'INCREASED', 'DECREASED', 'CANCELLED', 'EXHAUSTED', 'WON', 'LOST', 'CLOSED', 'REACTIVATED'))
);
CREATE INDEX "proxy_instruction_history_instruction_idx" ON "proxy_instruction_history"("instruction_id", "occurred_at");
ALTER TABLE "proxy_instruction_history" ADD CONSTRAINT "proxy_instruction_history_instruction_fkey" FOREIGN KEY ("instruction_id", "house_id") REFERENCES "proxy_instruction"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "proxy_instruction_history" ADD CONSTRAINT "proxy_instruction_history_command_fkey" FOREIGN KEY ("command_id") REFERENCES "auction_command"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------
-- Accepted bids (append-only; a correction may only set voided_by_correction_id once)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE "bid" (
    "id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "auction_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "bidder_id" UUID,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "bid_type" "bid_type" NOT NULL,
    "source" "bid_source" NOT NULL,
    "lot_sequence" BIGINT NOT NULL,
    "command_id" UUID NOT NULL,
    "proxy_instruction_id" UUID,
    "rule_version_id" UUID NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL,
    "accepted_at" TIMESTAMPTZ(3) NOT NULL,
    "voided_by_correction_id" UUID,
    CONSTRAINT "bid_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "bid_amount_chk" CHECK ("amount_minor" > 0),
    CONSTRAINT "bid_currency_chk" CHECK ("currency" ~ '^[A-Z]{3}$'),
    CONSTRAINT "bid_sequence_chk" CHECK ("lot_sequence" > 0),
    -- Only a floor bid (Phase 04) may be anonymous; no fake bidder records are ever created.
    CONSTRAINT "bid_bidder_chk" CHECK ("bidder_id" IS NOT NULL OR "source" = 'FLOOR'),
    CONSTRAINT "bid_automatic_chk" CHECK ("bid_type" <> 'AUTOMATIC' OR "proxy_instruction_id" IS NOT NULL)
);
CREATE UNIQUE INDEX "bid_id_house_id_key" ON "bid"("id", "house_id");
CREATE UNIQUE INDEX "bid_lot_id_lot_sequence_key" ON "bid"("lot_id", "lot_sequence");
CREATE INDEX "bid_auction_id_bidder_id_idx" ON "bid"("auction_id", "bidder_id");
CREATE INDEX "bid_command_id_idx" ON "bid"("command_id");
ALTER TABLE "bid" ADD CONSTRAINT "bid_lot_fkey" FOREIGN KEY ("lot_id", "house_id") REFERENCES "lot"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bid" ADD CONSTRAINT "bid_auction_fkey" FOREIGN KEY ("auction_id", "house_id") REFERENCES "auction"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bid" ADD CONSTRAINT "bid_bidder_fkey" FOREIGN KEY ("bidder_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bid" ADD CONSTRAINT "bid_command_fkey" FOREIGN KEY ("command_id") REFERENCES "auction_command"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bid" ADD CONSTRAINT "bid_instruction_fkey" FOREIGN KEY ("proxy_instruction_id", "house_id") REFERENCES "proxy_instruction"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bid" ADD CONSTRAINT "bid_rule_fkey" FOREIGN KEY ("rule_version_id", "house_id") REFERENCES "auction_rule_version"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------
-- Lot bidding state (hot row; lock target for every lot command). lot.status stays the single
-- authoritative lot execution state and is only changed while this row is locked FOR UPDATE.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE "lot_bidding_state" (
    "lot_id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "auction_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "current_price_minor" BIGINT,
    "leader_bidder_id" UUID,
    "leading_bid_id" UUID,
    "bid_count" INTEGER NOT NULL DEFAULT 0,
    "sequence" BIGINT NOT NULL DEFAULT 0,
    "public_sequence" BIGINT NOT NULL DEFAULT 0,
    "state_version" BIGINT NOT NULL DEFAULT 0,
    "reserve_met" BOOLEAN NOT NULL DEFAULT false,
    "outcome" "lot_outcome",
    "opened_at" TIMESTAMPTZ(3),
    "closing_started_at" TIMESTAMPTZ(3),
    "closed_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "lot_bidding_state_pkey" PRIMARY KEY ("lot_id"),
    CONSTRAINT "lot_bidding_state_currency_chk" CHECK ("currency" ~ '^[A-Z]{3}$'),
    CONSTRAINT "lot_bidding_state_price_chk" CHECK ("current_price_minor" IS NULL OR "current_price_minor" > 0),
    CONSTRAINT "lot_bidding_state_leading_chk" CHECK (("current_price_minor" IS NULL) = ("leading_bid_id" IS NULL)),
    CONSTRAINT "lot_bidding_state_seq_chk" CHECK ("sequence" >= "public_sequence" AND "public_sequence" >= 0 AND "state_version" >= 0 AND "bid_count" >= 0)
);
CREATE UNIQUE INDEX "lot_bidding_state_lot_id_house_id_key" ON "lot_bidding_state"("lot_id", "house_id");
CREATE INDEX "lot_bidding_state_auction_id_idx" ON "lot_bidding_state"("auction_id");
CREATE INDEX "lot_bidding_state_auction_leader_idx" ON "lot_bidding_state"("auction_id", "leader_bidder_id");
ALTER TABLE "lot_bidding_state" ADD CONSTRAINT "lot_bidding_state_lot_fkey" FOREIGN KEY ("lot_id", "house_id") REFERENCES "lot"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "lot_bidding_state" ADD CONSTRAINT "lot_bidding_state_auction_fkey" FOREIGN KEY ("auction_id", "house_id") REFERENCES "auction"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "lot_bidding_state" ADD CONSTRAINT "lot_bidding_state_leader_fkey" FOREIGN KEY ("leader_bidder_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "lot_bidding_state" ADD CONSTRAINT "lot_bidding_state_bid_fkey" FOREIGN KEY ("leading_bid_id", "house_id") REFERENCES "bid"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------
-- Bidder exposure lock rows (one per auction and bidder). Commitments are computed from the
-- authoritative tables while this row is locked; see docs/BIDDING_RULES.md (exposure).
-- ---------------------------------------------------------------------------------------------
CREATE TABLE "bidder_exposure" (
    "auction_id" UUID NOT NULL,
    "bidder_id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "lock_version" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "bidder_exposure_pkey" PRIMARY KEY ("auction_id", "bidder_id")
);
ALTER TABLE "bidder_exposure" ADD CONSTRAINT "bidder_exposure_auction_fkey" FOREIGN KEY ("auction_id", "house_id") REFERENCES "auction"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bidder_exposure" ADD CONSTRAINT "bidder_exposure_bidder_fkey" FOREIGN KEY ("bidder_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------
-- Append-only authoritative event history
-- ---------------------------------------------------------------------------------------------
CREATE TABLE "auction_event" (
    "id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "auction_id" UUID NOT NULL,
    "lot_id" UUID,
    "event_type" VARCHAR(60) NOT NULL,
    "schema_version" SMALLINT NOT NULL DEFAULT 1,
    "sequence" BIGINT NOT NULL,
    "public_sequence" BIGINT,
    "state_version" BIGINT NOT NULL,
    "visibility" "auction_event_visibility" NOT NULL,
    "actor_user_id" UUID,
    "subject_bidder_id" UUID,
    "correlation_id" VARCHAR(64),
    "causation_id" UUID,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "public_payload" JSONB,
    "private_payload" JSONB NOT NULL DEFAULT '{}',
    CONSTRAINT "auction_event_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "auction_event_sequence_chk" CHECK ("sequence" > 0),
    CONSTRAINT "auction_event_public_chk" CHECK ((("visibility" = 'PUBLIC') = ("public_sequence" IS NOT NULL)) AND ("visibility" = 'PUBLIC' OR "public_payload" IS NULL))
);
CREATE UNIQUE INDEX "auction_event_lot_sequence_key" ON "auction_event"("lot_id", "sequence") WHERE "lot_id" IS NOT NULL;
CREATE UNIQUE INDEX "auction_event_lot_public_sequence_key" ON "auction_event"("lot_id", "public_sequence") WHERE "lot_id" IS NOT NULL AND "public_sequence" IS NOT NULL;
CREATE UNIQUE INDEX "auction_event_auction_sequence_key" ON "auction_event"("auction_id", "sequence") WHERE "lot_id" IS NULL;
CREATE UNIQUE INDEX "auction_event_auction_public_sequence_key" ON "auction_event"("auction_id", "public_sequence") WHERE "lot_id" IS NULL AND "public_sequence" IS NOT NULL;
CREATE UNIQUE INDEX "auction_event_id_house_id_key" ON "auction_event"("id", "house_id");
CREATE INDEX "auction_event_auction_id_occurred_at_idx" ON "auction_event"("auction_id", "occurred_at");
CREATE INDEX "auction_event_causation_id_idx" ON "auction_event"("causation_id");
ALTER TABLE "auction_event" ADD CONSTRAINT "auction_event_auction_fkey" FOREIGN KEY ("auction_id", "house_id") REFERENCES "auction"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "auction_event" ADD CONSTRAINT "auction_event_lot_fkey" FOREIGN KEY ("lot_id", "house_id") REFERENCES "lot"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------
-- Transactional outbox (one message per committed event; at-least-once delivery)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE "outbox_message" (
    "id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "auction_id" UUID NOT NULL,
    "lot_id" UUID,
    "partition_key" VARCHAR(80) NOT NULL,
    "sequence" BIGINT NOT NULL,
    "status" "outbox_status" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_by" VARCHAR(80),
    "locked_until" TIMESTAMPTZ(3),
    "last_error" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "delivered_at" TIMESTAMPTZ(3),
    CONSTRAINT "outbox_message_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "outbox_message_attempts_chk" CHECK ("attempts" >= 0)
);
CREATE UNIQUE INDEX "outbox_message_event_id_key" ON "outbox_message"("event_id");
CREATE UNIQUE INDEX "outbox_message_event_id_house_id_key" ON "outbox_message"("event_id", "house_id");
CREATE INDEX "outbox_message_pending_idx" ON "outbox_message"("next_attempt_at", "created_at") WHERE "status" = 'PENDING';
CREATE INDEX "outbox_message_partition_idx" ON "outbox_message"("partition_key", "sequence");
ALTER TABLE "outbox_message" ADD CONSTRAINT "outbox_message_event_fkey" FOREIGN KEY ("event_id", "house_id") REFERENCES "auction_event"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------
-- Administrative corrections (append-only)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE "administrative_correction" (
    "id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "auction_id" UUID NOT NULL,
    "lot_id" UUID,
    "actor_user_id" UUID NOT NULL,
    "command_id" UUID NOT NULL,
    "correction_type" VARCHAR(40) NOT NULL,
    "target_type" VARCHAR(40) NOT NULL,
    "target_id" UUID NOT NULL,
    "reason" VARCHAR(1000) NOT NULL,
    "previous_state" JSONB NOT NULL,
    "corrected_state" JSONB NOT NULL,
    "financial_impact" VARCHAR(40) NOT NULL,
    "event_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "administrative_correction_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "administrative_correction_type_chk" CHECK ("correction_type" IN ('VOID_BID', 'VOID_AWARD', 'RESERVE_OVERRIDE')),
    CONSTRAINT "administrative_correction_reason_chk" CHECK (char_length(btrim("reason")) >= 5),
    CONSTRAINT "administrative_correction_impact_chk" CHECK ("financial_impact" IN ('NONE', 'SETTLEMENT_REVIEW_REQUIRED'))
);
CREATE UNIQUE INDEX "administrative_correction_id_house_id_key" ON "administrative_correction"("id", "house_id");
CREATE INDEX "administrative_correction_auction_idx" ON "administrative_correction"("auction_id", "created_at");
ALTER TABLE "administrative_correction" ADD CONSTRAINT "administrative_correction_auction_fkey" FOREIGN KEY ("auction_id", "house_id") REFERENCES "auction"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "administrative_correction" ADD CONSTRAINT "administrative_correction_lot_fkey" FOREIGN KEY ("lot_id", "house_id") REFERENCES "lot"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "administrative_correction" ADD CONSTRAINT "administrative_correction_actor_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "administrative_correction" ADD CONSTRAINT "administrative_correction_command_fkey" FOREIGN KEY ("command_id") REFERENCES "auction_command"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "administrative_correction" ADD CONSTRAINT "administrative_correction_event_fkey" FOREIGN KEY ("event_id", "house_id") REFERENCES "auction_event"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "bid" ADD CONSTRAINT "bid_voided_fkey" FOREIGN KEY ("voided_by_correction_id", "house_id") REFERENCES "administrative_correction"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------
-- Operational awards (FIND engine only; imported historical results stay on lot.sold_*)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE "auction_award" (
    "id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "auction_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "winner_bidder_id" UUID NOT NULL,
    "winning_bid_id" UUID NOT NULL,
    "hammer_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "closure_event_id" UUID NOT NULL,
    "rule_version_id" UUID NOT NULL,
    "closed_at" TIMESTAMPTZ(3) NOT NULL,
    "status" "award_status" NOT NULL DEFAULT 'AWAITING_SETTLEMENT',
    "below_reserve_override" BOOLEAN NOT NULL DEFAULT false,
    "voided_by_correction_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "auction_award_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "auction_award_hammer_chk" CHECK ("hammer_minor" > 0),
    CONSTRAINT "auction_award_currency_chk" CHECK ("currency" ~ '^[A-Z]{3}$'),
    CONSTRAINT "auction_award_void_chk" CHECK (("status" = 'VOIDED') = ("voided_by_correction_id" IS NOT NULL))
);
-- At most one non-voided award per lot.
CREATE UNIQUE INDEX "auction_award_one_per_lot_key" ON "auction_award"("lot_id") WHERE "status" <> 'VOIDED';
CREATE INDEX "auction_award_auction_id_idx" ON "auction_award"("auction_id", "closed_at");
CREATE INDEX "auction_award_winner_idx" ON "auction_award"("winner_bidder_id");
ALTER TABLE "auction_award" ADD CONSTRAINT "auction_award_lot_fkey" FOREIGN KEY ("lot_id", "house_id") REFERENCES "lot"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "auction_award" ADD CONSTRAINT "auction_award_auction_fkey" FOREIGN KEY ("auction_id", "house_id") REFERENCES "auction"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "auction_award" ADD CONSTRAINT "auction_award_winner_fkey" FOREIGN KEY ("winner_bidder_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "auction_award" ADD CONSTRAINT "auction_award_bid_fkey" FOREIGN KEY ("winning_bid_id", "house_id") REFERENCES "bid"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "auction_award" ADD CONSTRAINT "auction_award_event_fkey" FOREIGN KEY ("closure_event_id", "house_id") REFERENCES "auction_event"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "auction_award" ADD CONSTRAINT "auction_award_rule_fkey" FOREIGN KEY ("rule_version_id", "house_id") REFERENCES "auction_rule_version"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "auction_award" ADD CONSTRAINT "auction_award_voided_fkey" FOREIGN KEY ("voided_by_correction_id", "house_id") REFERENCES "administrative_correction"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =============================================================================================
-- Triggers (invariants Prisma cannot model)
-- =============================================================================================

-- True only inside the test-database cleanup transaction (SET LOCAL find.maintenance_purge = 'on').
CREATE FUNCTION "find_maintenance_purge"() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('find.maintenance_purge', true), '') = 'on'
$$;

-- 1) Append-only tables: no UPDATE, no DELETE.
CREATE FUNCTION "find_forbid_mutation"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF find_maintenance_purge() THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  RAISE EXCEPTION 'APPEND_ONLY: % on % is not allowed', TG_OP, TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

CREATE TRIGGER "auction_event_append_only" BEFORE UPDATE OR DELETE ON "auction_event" FOR EACH ROW EXECUTE FUNCTION find_forbid_mutation();
CREATE TRIGGER "proxy_instruction_history_append_only" BEFORE UPDATE OR DELETE ON "proxy_instruction_history" FOR EACH ROW EXECUTE FUNCTION find_forbid_mutation();
CREATE TRIGGER "auction_rule_version_append_only" BEFORE UPDATE OR DELETE ON "auction_rule_version" FOR EACH ROW EXECUTE FUNCTION find_forbid_mutation();
CREATE TRIGGER "bid_increment_schedule_append_only" BEFORE UPDATE OR DELETE ON "bid_increment_schedule" FOR EACH ROW EXECUTE FUNCTION find_forbid_mutation();
CREATE TRIGGER "bid_increment_band_append_only" BEFORE UPDATE OR DELETE ON "bid_increment_band" FOR EACH ROW EXECUTE FUNCTION find_forbid_mutation();
CREATE TRIGGER "administrative_correction_append_only" BEFORE UPDATE OR DELETE ON "administrative_correction" FOR EACH ROW EXECUTE FUNCTION find_forbid_mutation();

-- 2) Accepted bids: never deleted; the only permitted update marks the bid voided, once.
CREATE FUNCTION "find_bid_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF find_maintenance_purge() THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'APPEND_ONLY: accepted bids cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.voided_by_correction_id IS NOT NULL OR NEW.voided_by_correction_id IS NULL
     OR (to_jsonb(NEW) - 'voided_by_correction_id') <> (to_jsonb(OLD) - 'voided_by_correction_id') THEN
    RAISE EXCEPTION 'APPEND_ONLY: accepted bids are immutable (only a one-time void is allowed)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "bid_guard" BEFORE UPDATE OR DELETE ON "bid" FOR EACH ROW EXECUTE FUNCTION find_bid_guard();

-- 3) Awards: never deleted; only AWAITING_SETTLEMENT -> VOIDED (through a correction).
CREATE FUNCTION "find_award_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF find_maintenance_purge() THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'APPEND_ONLY: awards cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status <> 'AWAITING_SETTLEMENT' OR NEW.status <> 'VOIDED'
     OR (to_jsonb(NEW) - 'status' - 'voided_by_correction_id') <> (to_jsonb(OLD) - 'status' - 'voided_by_correction_id') THEN
    RAISE EXCEPTION 'APPEND_ONLY: an award can only be voided through a correction' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "auction_award_guard" BEFORE UPDATE OR DELETE ON "auction_award" FOR EACH ROW EXECUTE FUNCTION find_award_guard();

-- 4) Imported external historical auctions never enter execution, never take bids or
--    instructions and never produce FIND awards: enforced here as well as in the domain.
CREATE FUNCTION "find_forbid_historical"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "auction" a WHERE a."id" = NEW."auction_id" AND a."is_external_historical") THEN
    RAISE EXCEPTION 'HISTORICAL_AUCTION_NOT_BIDDABLE' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "auction_execution_not_historical" BEFORE INSERT ON "auction_execution" FOR EACH ROW EXECUTE FUNCTION find_forbid_historical();
CREATE TRIGGER "lot_bidding_state_not_historical" BEFORE INSERT ON "lot_bidding_state" FOR EACH ROW EXECUTE FUNCTION find_forbid_historical();
CREATE TRIGGER "bid_not_historical" BEFORE INSERT ON "bid" FOR EACH ROW EXECUTE FUNCTION find_forbid_historical();
CREATE TRIGGER "proxy_instruction_not_historical" BEFORE INSERT ON "proxy_instruction" FOR EACH ROW EXECUTE FUNCTION find_forbid_historical();
CREATE TRIGGER "auction_award_not_historical" BEFORE INSERT ON "auction_award" FOR EACH ROW EXECUTE FUNCTION find_forbid_historical();
CREATE TRIGGER "auction_rule_version_not_historical" BEFORE INSERT ON "auction_rule_version" FOR EACH ROW EXECUTE FUNCTION find_forbid_historical();

-- 5) Increment schedule shape, checked at COMMIT (deferred): positions 0..n-1, contiguous
--    bands starting at 0, only the last band open-ended.
CREATE FUNCTION "find_check_increment_schedule"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  prev_to BIGINT := 0;
  n INTEGER := 0;
  total INTEGER;
  b RECORD;
BEGIN
  SELECT count(*) INTO total FROM "bid_increment_band" WHERE "schedule_id" = NEW."schedule_id";
  FOR b IN SELECT "position", "from_minor", "to_minor" FROM "bid_increment_band" WHERE "schedule_id" = NEW."schedule_id" ORDER BY "position" LOOP
    IF b."position" <> n THEN
      RAISE EXCEPTION 'INVALID_INCREMENT_SCHEDULE: positions must be 0..n-1' USING ERRCODE = 'check_violation';
    END IF;
    IF b."from_minor" <> prev_to THEN
      RAISE EXCEPTION 'INVALID_INCREMENT_SCHEDULE: band % must start at %', n, prev_to USING ERRCODE = 'check_violation';
    END IF;
    IF b."to_minor" IS NULL AND n <> total - 1 THEN
      RAISE EXCEPTION 'INVALID_INCREMENT_SCHEDULE: only the last band may be open-ended' USING ERRCODE = 'check_violation';
    END IF;
    IF b."to_minor" IS NOT NULL AND n = total - 1 THEN
      RAISE EXCEPTION 'INVALID_INCREMENT_SCHEDULE: the last band must be open-ended' USING ERRCODE = 'check_violation';
    END IF;
    prev_to := coalesce(b."to_minor", 0);
    n := n + 1;
  END LOOP;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "bid_increment_band_shape" AFTER INSERT ON "bid_increment_band" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION find_check_increment_schedule();
