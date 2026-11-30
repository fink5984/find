-- CreateEnum
CREATE TYPE "auction_publication_status" AS ENUM ('DRAFT', 'SCHEDULED', 'PUBLISHED', 'CANCELLED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "auction_run_state" AS ENUM ('UPCOMING', 'OPEN', 'PAUSED', 'CLOSED');

-- CreateEnum
CREATE TYPE "tax_base" AS ENUM ('NONE', 'PREMIUM', 'HAMMER_AND_PREMIUM');

-- CreateEnum
CREATE TYPE "platform_role" AS ENUM ('USER', 'SUPER_ADMIN');

-- CreateEnum
CREATE TYPE "user_status" AS ENUM ('ACTIVE', 'DEACTIVATED');

-- CreateEnum
CREATE TYPE "house_status" AS ENUM ('ACTIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "house_role" AS ENUM ('OWNER', 'MANAGER', 'CATALOG_EDITOR', 'AUCTIONEER', 'SUPPORT', 'READ_ONLY');

-- CreateEnum
CREATE TYPE "membership_status" AS ENUM ('ACTIVE', 'SUSPENDED', 'REMOVED');

-- CreateEnum
CREATE TYPE "invitation_status" AS ENUM ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "media_status" AS ENUM ('PENDING', 'READY', 'REJECTED', 'DELETED');

-- CreateEnum
CREATE TYPE "import_status" AS ENUM ('UPLOADED', 'MAPPED', 'COMMITTED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "registration_status" AS ENUM ('PENDING', 'INFO_REQUESTED', 'APPROVED', 'DECLINED', 'SUSPENDED', 'REVOKED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "email_status" AS ENUM ('QUEUED', 'SENT', 'CAPTURED', 'FAILED');

-- DropIndex
DROP INDEX "auction_status_starts_at_idx";

-- AlterTable
ALTER TABLE "auction_house" ADD COLUMN     "default_currency" CHAR(3) NOT NULL DEFAULT 'ILS',
ADD COLUMN     "status" "house_status" NOT NULL DEFAULT 'ACTIVE',
ADD COLUMN     "suspended_at" TIMESTAMPTZ(3),
ADD COLUMN     "suspended_reason" VARCHAR(500);

-- AlterTable
ALTER TABLE "auction" ADD COLUMN     "auction_number" VARCHAR(20),
ADD COLUMN     "bidding_rules" JSONB,
ADD COLUMN     "buyer_premium_bps" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "collection_info" TEXT,
ADD COLUMN     "contact_info" VARCHAR(1000),
ADD COLUMN     "cover_asset_id" UUID,
ADD COLUMN     "created_by_id" UUID,
ADD COLUMN     "fee_version" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "preview_ends_at" TIMESTAMPTZ(3),
ADD COLUMN     "preview_starts_at" TIMESTAMPTZ(3),
ADD COLUMN     "publication_status" "auction_publication_status" NOT NULL DEFAULT 'DRAFT',
ADD COLUMN     "publish_at" TIMESTAMPTZ(3),
ADD COLUMN     "published_at" TIMESTAMPTZ(3),
ADD COLUMN     "registration_closes_at" TIMESTAMPTZ(3),
ADD COLUMN     "registration_notes" TEXT,
ADD COLUMN     "registration_required" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "run_state" "auction_run_state" NOT NULL DEFAULT 'UPCOMING',
ADD COLUMN     "shipping_info" TEXT,
ADD COLUMN     "subtitle" VARCHAR(250),
ADD COLUMN     "tax_base" "tax_base" NOT NULL DEFAULT 'PREMIUM',
ADD COLUMN     "tax_rate_bps" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "terms" TEXT,
ADD COLUMN     "updated_by_id" UUID;

-- AlterTable
ALTER TABLE "lot" ADD COLUMN     "condition_report" TEXT,
ADD COLUMN     "created_by_id" UUID,
ADD COLUMN     "external_ref" VARCHAR(100),
ADD COLUMN     "internal_notes" TEXT,
ADD COLUMN     "provenance" TEXT,
ADD COLUMN     "published_at" TIMESTAMPTZ(3),
ADD COLUMN     "reserve_price_minor" BIGINT,
ADD COLUMN     "subtitle" VARCHAR(250),
ADD COLUMN     "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "updated_by_id" UUID;

-- AlterTable
ALTER TABLE "lot_image" ADD COLUMN     "asset_id" UUID,
ADD COLUMN     "thumb_key" VARCHAR(300);


-- Data migration: split the package-01 auction "status" into publication status + run state.
-- (Reviewed by hand; preserves every existing auction.)
UPDATE "auction" SET
  "publication_status" = CASE "status"
      WHEN 'DRAFT' THEN 'DRAFT'::"auction_publication_status"
      WHEN 'CANCELLED' THEN 'CANCELLED'::"auction_publication_status"
      ELSE 'PUBLISHED'::"auction_publication_status" END,
  "run_state" = CASE "status"
      WHEN 'OPEN' THEN 'OPEN'::"auction_run_state"
      WHEN 'PAUSED' THEN 'PAUSED'::"auction_run_state"
      WHEN 'CLOSED' THEN 'CLOSED'::"auction_run_state"
      ELSE 'UPCOMING'::"auction_run_state" END,
  "published_at" = CASE WHEN "status" IN ('PUBLISHED', 'OPEN', 'PAUSED', 'CLOSED') THEN "created_at" ELSE NULL END;

UPDATE "lot" SET "published_at" = "created_at" WHERE "publication_status" = 'PUBLISHED';

ALTER TABLE "auction" DROP COLUMN "status";

-- DropEnum
DROP TYPE "auction_status";

-- CreateTable
CREATE TABLE "app_user" (
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "email_verified" BOOLEAN NOT NULL DEFAULT false,
    "image" VARCHAR(500),
    "platform_role" "platform_role" NOT NULL DEFAULT 'USER',
    "status" "user_status" NOT NULL DEFAULT 'ACTIVE',
    "deactivated_at" TIMESTAMPTZ(3),
    "preferred_locale" VARCHAR(5),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "app_user_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_session" (
    "id" UUID NOT NULL,
    "token" VARCHAR(255) NOT NULL,
    "user_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "ip_address" VARCHAR(64),
    "user_agent" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "auth_session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_account" (
    "id" UUID NOT NULL,
    "account_id" VARCHAR(255) NOT NULL,
    "provider_id" VARCHAR(64) NOT NULL,
    "user_id" UUID NOT NULL,
    "access_token" TEXT,
    "refresh_token" TEXT,
    "id_token" TEXT,
    "access_token_expires_at" TIMESTAMPTZ(3),
    "refresh_token_expires_at" TIMESTAMPTZ(3),
    "scope" VARCHAR(500),
    "password" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "auth_account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_verification" (
    "id" UUID NOT NULL,
    "identifier" VARCHAR(255) NOT NULL,
    "value" VARCHAR(500) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "auth_verification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_rate_limit" (
    "id" UUID NOT NULL,
    "key" VARCHAR(255) NOT NULL,
    "count" INTEGER NOT NULL,
    "last_request" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "auth_rate_limit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_login_throttle" (
    "email_hash" CHAR(64) NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "window_start" TIMESTAMPTZ(3) NOT NULL,
    "locked_until" TIMESTAMPTZ(3),

    CONSTRAINT "auth_login_throttle_pkey" PRIMARY KEY ("email_hash")
);

-- CreateTable
CREATE TABLE "house_membership" (
    "id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "house_role" NOT NULL,
    "status" "membership_status" NOT NULL DEFAULT 'ACTIVE',
    "invited_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "house_membership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "house_invitation" (
    "id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "role" "house_role" NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "status" "invitation_status" NOT NULL DEFAULT 'PENDING',
    "invited_by_id" UUID,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "accepted_at" TIMESTAMPTZ(3),
    "accepted_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "house_invitation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_asset" (
    "id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "uploaded_by_id" UUID,
    "status" "media_status" NOT NULL DEFAULT 'PENDING',
    "original_filename" VARCHAR(255) NOT NULL,
    "content_type" VARCHAR(100) NOT NULL,
    "byte_size" INTEGER NOT NULL,
    "sha256" CHAR(64),
    "original_key" VARCHAR(300) NOT NULL,
    "display_key" VARCHAR(300),
    "thumb_key" VARCHAR(300),
    "width" INTEGER,
    "height" INTEGER,
    "reject_reason" VARCHAR(300),
    "processed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "media_asset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "catalog_import" (
    "id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "auction_id" UUID NOT NULL,
    "created_by_id" UUID,
    "status" "import_status" NOT NULL DEFAULT 'UPLOADED',
    "filename" VARCHAR(255) NOT NULL,
    "file_hash" CHAR(64) NOT NULL,
    "format" VARCHAR(8) NOT NULL,
    "header_row_index" INTEGER NOT NULL,
    "headers" JSONB NOT NULL,
    "rows" JSONB NOT NULL,
    "mapping" JSONB,
    "options" JSONB,
    "summary" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "committed_at" TIMESTAMPTZ(3),

    CONSTRAINT "catalog_import_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bidder_registration" (
    "id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "auction_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "status" "registration_status" NOT NULL DEFAULT 'PENDING',
    "bidding_limit_minor" BIGINT,
    "buyer_message" VARCHAR(2000),
    "staff_message" VARCHAR(2000),
    "internal_note" VARCHAR(2000),
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "bidder_registration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bidder_registration_event" (
    "id" UUID NOT NULL,
    "registration_id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "actor_user_id" UUID,
    "from_status" "registration_status",
    "to_status" "registration_status" NOT NULL,
    "bidding_limit_minor" BIGINT,
    "note" VARCHAR(2000),
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bidder_registration_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auction_publication_event" (
    "id" UUID NOT NULL,
    "auction_id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "actor_user_id" UUID,
    "from_status" "auction_publication_status" NOT NULL,
    "to_status" "auction_publication_status" NOT NULL,
    "lot_count" INTEGER,
    "note" VARCHAR(500),
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auction_publication_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_event" (
    "id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_user_id" UUID,
    "house_id" UUID,
    "action" VARCHAR(80) NOT NULL,
    "target_type" VARCHAR(40) NOT NULL,
    "target_id" VARCHAR(64),
    "request_id" VARCHAR(64),
    "metadata" JSONB,

    CONSTRAINT "audit_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbound_email" (
    "id" UUID NOT NULL,
    "to_address" VARCHAR(254) NOT NULL,
    "template" VARCHAR(50) NOT NULL,
    "subject" VARCHAR(250) NOT NULL,
    "body_text" TEXT,
    "status" "email_status" NOT NULL DEFAULT 'QUEUED',
    "error" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMPTZ(3),

    CONSTRAINT "outbound_email_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "app_user_email_key" ON "app_user"("email");

-- CreateIndex
CREATE UNIQUE INDEX "auth_session_token_key" ON "auth_session"("token");

-- CreateIndex
CREATE INDEX "auth_session_user_id_idx" ON "auth_session"("user_id");

-- CreateIndex
CREATE INDEX "auth_account_user_id_idx" ON "auth_account"("user_id");

-- CreateIndex
CREATE INDEX "auth_verification_identifier_idx" ON "auth_verification"("identifier");

-- CreateIndex
CREATE UNIQUE INDEX "auth_rate_limit_key_key" ON "auth_rate_limit"("key");

-- CreateIndex
CREATE INDEX "house_membership_user_id_status_idx" ON "house_membership"("user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "house_membership_house_id_user_id_key" ON "house_membership"("house_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "house_invitation_token_hash_key" ON "house_invitation"("token_hash");

-- CreateIndex
CREATE INDEX "house_invitation_house_id_status_idx" ON "house_invitation"("house_id", "status");

-- CreateIndex
CREATE INDEX "house_invitation_email_status_idx" ON "house_invitation"("email", "status");

-- CreateIndex
CREATE INDEX "media_asset_house_id_status_created_at_idx" ON "media_asset"("house_id", "status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "media_asset_id_house_id_key" ON "media_asset"("id", "house_id");

-- CreateIndex
CREATE INDEX "catalog_import_auction_id_created_at_idx" ON "catalog_import"("auction_id", "created_at");

-- CreateIndex
CREATE INDEX "catalog_import_auction_id_file_hash_idx" ON "catalog_import"("auction_id", "file_hash");

-- CreateIndex
CREATE INDEX "bidder_registration_house_id_status_idx" ON "bidder_registration"("house_id", "status");

-- CreateIndex
CREATE INDEX "bidder_registration_user_id_idx" ON "bidder_registration"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "bidder_registration_auction_id_user_id_key" ON "bidder_registration"("auction_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "bidder_registration_id_house_id_key" ON "bidder_registration"("id", "house_id");

-- CreateIndex
CREATE INDEX "bidder_registration_event_registration_id_occurred_at_idx" ON "bidder_registration_event"("registration_id", "occurred_at");

-- CreateIndex
CREATE INDEX "auction_publication_event_auction_id_occurred_at_idx" ON "auction_publication_event"("auction_id", "occurred_at");

-- CreateIndex
CREATE INDEX "audit_event_house_id_occurred_at_idx" ON "audit_event"("house_id", "occurred_at");

-- CreateIndex
CREATE INDEX "audit_event_actor_user_id_occurred_at_idx" ON "audit_event"("actor_user_id", "occurred_at");

-- CreateIndex
CREATE INDEX "audit_event_action_occurred_at_idx" ON "audit_event"("action", "occurred_at");

-- CreateIndex
CREATE INDEX "outbound_email_to_address_created_at_idx" ON "outbound_email"("to_address", "created_at");

-- CreateIndex
CREATE INDEX "auction_publication_status_starts_at_idx" ON "auction"("publication_status", "starts_at");

-- CreateIndex
CREATE INDEX "auction_publication_status_publish_at_idx" ON "auction"("publication_status", "publish_at");

-- CreateIndex
CREATE UNIQUE INDEX "auction_house_id_auction_number_key" ON "auction"("house_id", "auction_number");

-- CreateIndex
CREATE INDEX "lot_house_id_external_ref_idx" ON "lot"("house_id", "external_ref");

-- CreateIndex
CREATE INDEX "lot_image_asset_id_idx" ON "lot_image"("asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "lot_image_lot_id_asset_id_key" ON "lot_image"("lot_id", "asset_id");

-- AddForeignKey
ALTER TABLE "auth_session" ADD CONSTRAINT "auth_session_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth_account" ADD CONSTRAINT "auth_account_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "house_membership" ADD CONSTRAINT "house_membership_house_id_fkey" FOREIGN KEY ("house_id") REFERENCES "auction_house"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "house_membership" ADD CONSTRAINT "house_membership_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "house_invitation" ADD CONSTRAINT "house_invitation_house_id_fkey" FOREIGN KEY ("house_id") REFERENCES "auction_house"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auction" ADD CONSTRAINT "auction_cover_asset_id_house_id_fkey" FOREIGN KEY ("cover_asset_id", "house_id") REFERENCES "media_asset"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot_image" ADD CONSTRAINT "lot_image_asset_id_house_id_fkey" FOREIGN KEY ("asset_id", "house_id") REFERENCES "media_asset"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_asset" ADD CONSTRAINT "media_asset_house_id_fkey" FOREIGN KEY ("house_id") REFERENCES "auction_house"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "catalog_import" ADD CONSTRAINT "catalog_import_house_id_fkey" FOREIGN KEY ("house_id") REFERENCES "auction_house"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "catalog_import" ADD CONSTRAINT "catalog_import_auction_id_house_id_fkey" FOREIGN KEY ("auction_id", "house_id") REFERENCES "auction"("id", "house_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bidder_registration" ADD CONSTRAINT "bidder_registration_house_id_fkey" FOREIGN KEY ("house_id") REFERENCES "auction_house"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bidder_registration" ADD CONSTRAINT "bidder_registration_auction_id_house_id_fkey" FOREIGN KEY ("auction_id", "house_id") REFERENCES "auction"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bidder_registration" ADD CONSTRAINT "bidder_registration_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bidder_registration_event" ADD CONSTRAINT "bidder_registration_event_registration_id_house_id_fkey" FOREIGN KEY ("registration_id", "house_id") REFERENCES "bidder_registration"("id", "house_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auction_publication_event" ADD CONSTRAINT "auction_publication_event_auction_id_house_id_fkey" FOREIGN KEY ("auction_id", "house_id") REFERENCES "auction"("id", "house_id") ON DELETE CASCADE ON UPDATE CASCADE;



-- ---------------------------------------------------------------------------
-- Hand-written CHECK constraints for package 02 (reviewed).
-- ---------------------------------------------------------------------------
ALTER TABLE "auction_house" ADD CONSTRAINT "auction_house_default_currency_chk" CHECK ("default_currency" ~ '^[A-Z]{3}$');
ALTER TABLE "auction" ADD CONSTRAINT "auction_number_format_chk" CHECK ("auction_number" IS NULL OR "auction_number" ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,19}$');
ALTER TABLE "auction" ADD CONSTRAINT "auction_premium_bps_chk" CHECK ("buyer_premium_bps" BETWEEN 0 AND 10000);
ALTER TABLE "auction" ADD CONSTRAINT "auction_tax_bps_chk" CHECK ("tax_rate_bps" BETWEEN 0 AND 10000);
ALTER TABLE "auction" ADD CONSTRAINT "auction_preview_range_chk" CHECK ("preview_starts_at" IS NULL OR "preview_ends_at" IS NULL OR "preview_ends_at" > "preview_starts_at");
ALTER TABLE "auction" ADD CONSTRAINT "auction_scheduled_has_time_chk" CHECK ("publication_status" <> 'SCHEDULED' OR "publish_at" IS NOT NULL);
ALTER TABLE "lot" ADD CONSTRAINT "lot_reserve_chk" CHECK ("reserve_price_minor" IS NULL OR "reserve_price_minor" >= 0);
ALTER TABLE "lot" ADD CONSTRAINT "lot_tags_count_chk" CHECK (cardinality("tags") <= 20);
ALTER TABLE "lot_image" ADD CONSTRAINT "lot_image_thumb_key_chk" CHECK ("thumb_key" IS NULL OR "thumb_key" !~ '(^/|..|://)');
ALTER TABLE "media_asset" ADD CONSTRAINT "media_asset_size_chk" CHECK ("byte_size" > 0);
ALTER TABLE "media_asset" ADD CONSTRAINT "media_asset_keys_chk" CHECK ("original_key" !~ '(^/|..|://)' AND ("display_key" IS NULL OR "display_key" !~ '(^/|..|://)'));
ALTER TABLE "house_invitation" ADD CONSTRAINT "house_invitation_email_lower_chk" CHECK ("email" = lower("email"));
ALTER TABLE "bidder_registration" ADD CONSTRAINT "bidder_registration_limit_chk" CHECK ("bidding_limit_minor" IS NULL OR "bidding_limit_minor" > 0);
ALTER TABLE "app_user" ADD CONSTRAINT "app_user_email_lower_chk" CHECK ("email" = lower("email"));
