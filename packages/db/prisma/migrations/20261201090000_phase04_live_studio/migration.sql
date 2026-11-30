-- CreateEnum
CREATE TYPE "live_session_kind" AS ENUM ('PRODUCTION', 'REHEARSAL', 'SIMULATION');

-- CreateEnum
CREATE TYPE "live_prep_status" AS ENUM ('PREPARING', 'READY');

-- CreateEnum
CREATE TYPE "live_staff_role" AS ENUM ('AUCTIONEER', 'CLERK', 'SECONDARY_OPERATOR', 'SUPERVISOR', 'OBSERVER', 'BROADCASTER');

-- CreateEnum
CREATE TYPE "live_queue_state" AS ENUM ('PENDING', 'SKIPPED', 'ACTIVE', 'DONE');

-- CreateEnum
CREATE TYPE "live_phone_status" AS ENUM ('SCHEDULED', 'READY', 'CONNECTED', 'DONE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "broadcast_status" AS ENUM ('OFFLINE', 'CONNECTING', 'LIVE', 'RECONNECTING', 'BROADCAST_PAUSED', 'BROADCAST_ENDED');

-- CreateEnum
CREATE TYPE "broadcast_publisher_mode" AS ENUM ('BROWSER', 'INGRESS');

-- AlterTable
ALTER TABLE "lot_bidding_state" ADD COLUMN     "closing_stage" SMALLINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "live_session" (
    "id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "auction_id" UUID NOT NULL,
    "kind" "live_session_kind" NOT NULL DEFAULT 'PRODUCTION',
    "source_auction_id" UUID,
    "prep_status" "live_prep_status" NOT NULL DEFAULT 'PREPARING',
    "current_lot_id" UUID,
    "acceptance_policy" VARCHAR(20) NOT NULL DEFAULT 'AUTOMATIC',
    "auto_advance_seconds" INTEGER,
    "broadcast_failure_policy" VARCHAR(30) NOT NULL DEFAULT 'CONTINUE_WITH_WARNING',
    "public_bid_sources" BOOLEAN NOT NULL DEFAULT true,
    "sequence" BIGINT NOT NULL DEFAULT 0,
    "state_version" BIGINT NOT NULL DEFAULT 0,
    "ready_at" TIMESTAMPTZ(3),
    "started_at" TIMESTAMPTZ(3),
    "paused_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "live_session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "live_session_staff" (
    "session_id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "live_staff_role" NOT NULL,
    "assigned_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "live_session_staff_pkey" PRIMARY KEY ("session_id","user_id","role")
);

-- CreateTable
CREATE TABLE "live_operator_lease" (
    "session_id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "holder_user_id" UUID,
    "holder_client_id" VARCHAR(64),
    "acquired_at" TIMESTAMPTZ(3),
    "renewed_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "live_operator_lease_pkey" PRIMARY KEY ("session_id")
);

-- CreateTable
CREATE TABLE "live_queue_entry" (
    "session_id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "state" "live_queue_state" NOT NULL DEFAULT 'PENDING',
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "live_queue_entry_pkey" PRIMARY KEY ("session_id","lot_id")
);

-- CreateTable
CREATE TABLE "live_paddle" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "paddle_number" VARCHAR(8) NOT NULL,
    "bidder_user_id" UUID NOT NULL,
    "identity_verified" BOOLEAN NOT NULL DEFAULT false,
    "registered_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "live_paddle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "live_phone_assignment" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "bidder_user_id" UUID NOT NULL,
    "staff_user_id" UUID NOT NULL,
    "status" "live_phone_status" NOT NULL DEFAULT 'SCHEDULED',
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "live_phone_assignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "broadcast_session" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "provider" VARCHAR(20) NOT NULL,
    "room_name" VARCHAR(120) NOT NULL,
    "status" "broadcast_status" NOT NULL DEFAULT 'OFFLINE',
    "publisher_mode" "broadcast_publisher_mode" NOT NULL DEFAULT 'BROWSER',
    "publisher_user_id" UUID,
    "ingress_id" VARCHAR(80),
    "started_at" TIMESTAMPTZ(3),
    "ended_at" TIMESTAMPTZ(3),
    "last_status_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "broadcast_session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "broadcast_access_grant" (
    "id" UUID NOT NULL,
    "broadcast_id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "user_id" UUID,
    "identity" VARCHAR(120) NOT NULL,
    "grant_role" VARCHAR(20) NOT NULL,
    "can_publish" BOOLEAN NOT NULL,
    "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "broadcast_access_grant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "broadcast_recording" (
    "id" UUID NOT NULL,
    "broadcast_id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "provider_egress_id" VARCHAR(80),
    "status" VARCHAR(20) NOT NULL,
    "storage_ref" VARCHAR(500),
    "requested_by_user_id" UUID NOT NULL,
    "started_at" TIMESTAMPTZ(3),
    "ended_at" TIMESTAMPTZ(3),
    "retention_until" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "broadcast_recording_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hall_display_access" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "label" VARCHAR(80) NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "mode" VARCHAR(12) NOT NULL DEFAULT 'COMBINED',
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "last_seen_at" TIMESTAMPTZ(3),

    CONSTRAINT "hall_display_access_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "live_session_event" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "sequence" BIGINT NOT NULL,
    "event_type" VARCHAR(60) NOT NULL,
    "visibility" VARCHAR(10) NOT NULL,
    "actor_user_id" UUID,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "live_session_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "live_session_auction_id_key" ON "live_session"("auction_id");

-- CreateIndex
CREATE INDEX "live_session_house_id_idx" ON "live_session"("house_id");

-- CreateIndex
CREATE UNIQUE INDEX "live_session_id_house_id_key" ON "live_session"("id", "house_id");

-- CreateIndex
CREATE UNIQUE INDEX "live_session_auction_id_house_id_key" ON "live_session"("auction_id", "house_id");

-- CreateIndex
CREATE INDEX "live_session_staff_user_id_idx" ON "live_session_staff"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "live_operator_lease_session_id_house_id_key" ON "live_operator_lease"("session_id", "house_id");

-- CreateIndex
CREATE UNIQUE INDEX "live_queue_entry_session_id_position_key" ON "live_queue_entry"("session_id", "position");

-- CreateIndex
CREATE INDEX "live_paddle_session_id_idx" ON "live_paddle"("session_id");

-- CreateIndex
CREATE INDEX "live_phone_assignment_session_id_lot_id_idx" ON "live_phone_assignment"("session_id", "lot_id");

-- CreateIndex
CREATE UNIQUE INDEX "broadcast_session_room_name_key" ON "broadcast_session"("room_name");

-- CreateIndex
CREATE INDEX "broadcast_session_session_id_idx" ON "broadcast_session"("session_id");

-- CreateIndex
CREATE UNIQUE INDEX "broadcast_session_id_house_id_key" ON "broadcast_session"("id", "house_id");

-- CreateIndex
CREATE INDEX "broadcast_access_grant_broadcast_id_issued_at_idx" ON "broadcast_access_grant"("broadcast_id", "issued_at");

-- CreateIndex
CREATE INDEX "broadcast_recording_broadcast_id_idx" ON "broadcast_recording"("broadcast_id");

-- CreateIndex
CREATE UNIQUE INDEX "hall_display_access_token_hash_key" ON "hall_display_access"("token_hash");

-- CreateIndex
CREATE INDEX "hall_display_access_session_id_idx" ON "hall_display_access"("session_id");

-- CreateIndex
CREATE UNIQUE INDEX "live_session_event_session_id_sequence_key" ON "live_session_event"("session_id", "sequence");

-- AddForeignKey
ALTER TABLE "live_session" ADD CONSTRAINT "live_session_auction_id_house_id_fkey" FOREIGN KEY ("auction_id", "house_id") REFERENCES "auction"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_session" ADD CONSTRAINT "live_session_current_lot_id_house_id_fkey" FOREIGN KEY ("current_lot_id", "house_id") REFERENCES "lot"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_session_staff" ADD CONSTRAINT "live_session_staff_session_id_house_id_fkey" FOREIGN KEY ("session_id", "house_id") REFERENCES "live_session"("id", "house_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_session_staff" ADD CONSTRAINT "live_session_staff_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_operator_lease" ADD CONSTRAINT "live_operator_lease_session_id_house_id_fkey" FOREIGN KEY ("session_id", "house_id") REFERENCES "live_session"("id", "house_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_queue_entry" ADD CONSTRAINT "live_queue_entry_session_id_house_id_fkey" FOREIGN KEY ("session_id", "house_id") REFERENCES "live_session"("id", "house_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_queue_entry" ADD CONSTRAINT "live_queue_entry_lot_id_house_id_fkey" FOREIGN KEY ("lot_id", "house_id") REFERENCES "lot"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_paddle" ADD CONSTRAINT "live_paddle_session_id_house_id_fkey" FOREIGN KEY ("session_id", "house_id") REFERENCES "live_session"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_paddle" ADD CONSTRAINT "live_paddle_bidder_user_id_fkey" FOREIGN KEY ("bidder_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_phone_assignment" ADD CONSTRAINT "live_phone_assignment_session_id_house_id_fkey" FOREIGN KEY ("session_id", "house_id") REFERENCES "live_session"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_phone_assignment" ADD CONSTRAINT "live_phone_assignment_lot_id_house_id_fkey" FOREIGN KEY ("lot_id", "house_id") REFERENCES "lot"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_phone_assignment" ADD CONSTRAINT "live_phone_assignment_bidder_user_id_fkey" FOREIGN KEY ("bidder_user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "broadcast_session" ADD CONSTRAINT "broadcast_session_session_id_house_id_fkey" FOREIGN KEY ("session_id", "house_id") REFERENCES "live_session"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "broadcast_access_grant" ADD CONSTRAINT "broadcast_access_grant_broadcast_id_house_id_fkey" FOREIGN KEY ("broadcast_id", "house_id") REFERENCES "broadcast_session"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "broadcast_recording" ADD CONSTRAINT "broadcast_recording_broadcast_id_house_id_fkey" FOREIGN KEY ("broadcast_id", "house_id") REFERENCES "broadcast_session"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hall_display_access" ADD CONSTRAINT "hall_display_access_session_id_house_id_fkey" FOREIGN KEY ("session_id", "house_id") REFERENCES "live_session"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_session_event" ADD CONSTRAINT "live_session_event_session_id_house_id_fkey" FOREIGN KEY ("session_id", "house_id") REFERENCES "live_session"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ============================================================================================
-- Reviewed invariants (package 04). Prisma cannot model these; they are the database-level
-- guarantees of the live studio. All statements are additive: no existing row is changed.
-- ============================================================================================

-- 1) Closing call of the engine (1 = going once, 2 = going twice).
ALTER TABLE "lot_bidding_state" ADD CONSTRAINT "lot_bidding_state_closing_stage_chk" CHECK ("closing_stage" BETWEEN 0 AND 2);

-- 2) Session policies are enumerated (only AUTOMATIC acceptance exists in package 04).
ALTER TABLE "live_session" ADD CONSTRAINT "live_session_acceptance_policy_chk" CHECK ("acceptance_policy" IN ('AUTOMATIC'));
ALTER TABLE "live_session" ADD CONSTRAINT "live_session_broadcast_failure_policy_chk" CHECK ("broadcast_failure_policy" IN ('CONTINUE_WITH_WARNING', 'REQUEST_INTERVENTION', 'PAUSE_AUCTION'));
ALTER TABLE "live_session" ADD CONSTRAINT "live_session_auto_advance_chk" CHECK ("auto_advance_seconds" IS NULL OR "auto_advance_seconds" BETWEEN 3 AND 600);
ALTER TABLE "live_session" ADD CONSTRAINT "live_session_sequence_chk" CHECK ("sequence" >= 0 AND "state_version" >= 0);
ALTER TABLE "live_queue_entry" ADD CONSTRAINT "live_queue_entry_position_chk" CHECK ("position" >= 0);

-- 3) Paddles: format, and one active paddle number / one active paddle per bidder per session.
ALTER TABLE "live_paddle" ADD CONSTRAINT "live_paddle_number_chk" CHECK ("paddle_number" ~ '^[0-9]{1,5}[A-Z]?$');
CREATE UNIQUE INDEX "live_paddle_active_number_key" ON "live_paddle" ("session_id", "paddle_number") WHERE "revoked_at" IS NULL;
CREATE UNIQUE INDEX "live_paddle_active_bidder_key" ON "live_paddle" ("session_id", "bidder_user_id") WHERE "revoked_at" IS NULL;

-- 4) One live telephone assignment per bidder and lot.
CREATE UNIQUE INDEX "live_phone_assignment_active_key" ON "live_phone_assignment" ("lot_id", "bidder_user_id") WHERE "status" <> 'CANCELLED';

-- 5) Broadcasting: at most one non-ended broadcast per session; only publisher grants publish.
CREATE UNIQUE INDEX "broadcast_session_one_active_key" ON "broadcast_session" ("session_id") WHERE "status" <> 'BROADCAST_ENDED';
ALTER TABLE "broadcast_session" ADD CONSTRAINT "broadcast_session_provider_chk" CHECK ("provider" IN ('livekit', 'disabled'));
ALTER TABLE "broadcast_access_grant" ADD CONSTRAINT "broadcast_access_grant_role_chk" CHECK ("grant_role" IN ('PUBLISHER', 'STAFF_VIEWER', 'DISPLAY'));
ALTER TABLE "broadcast_access_grant" ADD CONSTRAINT "broadcast_access_grant_publish_chk" CHECK (NOT "can_publish" OR "grant_role" = 'PUBLISHER');
ALTER TABLE "broadcast_recording" ADD CONSTRAINT "broadcast_recording_status_chk" CHECK ("status" IN ('REQUESTED', 'ACTIVE', 'COMPLETED', 'FAILED', 'STOPPED'));

-- 6) Hall display: hashed secret only, enumerated modes.
ALTER TABLE "hall_display_access" ADD CONSTRAINT "hall_display_access_mode_chk" CHECK ("mode" IN ('IMAGE', 'PRICE', 'COMBINED', 'VIDEO'));
ALTER TABLE "hall_display_access" ADD CONSTRAINT "hall_display_access_hash_chk" CHECK ("token_hash" ~ '^[0-9a-f]{64}$');

-- 7) Session event stream: enumerated visibility, append-only.
ALTER TABLE "live_session_event" ADD CONSTRAINT "live_session_event_visibility_chk" CHECK ("visibility" IN ('PUBLIC', 'STAFF'));
ALTER TABLE "live_session_event" ADD CONSTRAINT "live_session_event_sequence_chk" CHECK ("sequence" > 0);
CREATE TRIGGER "live_session_event_append_only" BEFORE UPDATE OR DELETE ON "live_session_event" FOR EACH ROW EXECUTE FUNCTION find_forbid_mutation();

-- 8) Imported historical auctions never enter the live execution system.
CREATE TRIGGER "live_session_not_historical" BEFORE INSERT ON "live_session" FOR EACH ROW EXECUTE FUNCTION find_forbid_historical();

-- 9) Rehearsal and simulation sessions run only on sandbox auctions (never public, never real
--    results); production sessions never run on a sandbox auction.
CREATE FUNCTION "find_live_session_kind"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sandbox BOOLEAN;
BEGIN
  SELECT a."is_sandbox" INTO sandbox FROM "auction" a WHERE a."id" = NEW."auction_id";
  IF NEW."kind" <> 'PRODUCTION' AND NOT sandbox THEN
    RAISE EXCEPTION 'LIVE_SESSION_KIND: % sessions require a sandbox auction', NEW."kind" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."kind" = 'PRODUCTION' AND sandbox THEN
    RAISE EXCEPTION 'LIVE_SESSION_KIND: production sessions cannot run on a sandbox auction' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "live_session_kind_guard" BEFORE INSERT OR UPDATE OF "kind", "auction_id" ON "live_session" FOR EACH ROW EXECUTE FUNCTION find_live_session_kind();
