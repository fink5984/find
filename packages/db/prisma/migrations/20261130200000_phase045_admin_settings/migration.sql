-- Phase 04.5: platform administration, typed settings, commercial configuration, website content.
-- Generated with prisma migrate diff, then reviewed; invariants Prisma cannot model are appended below.
-- Note: the new enum value user_status.SUSPENDED is not referenced in this migration (PostgreSQL
-- forbids using a value added in the same transaction); the service layer keeps status and
-- suspended_at consistent.
-- AlterEnum
ALTER TYPE "user_status" ADD VALUE 'SUSPENDED';

-- AlterTable
ALTER TABLE "app_user" ADD COLUMN     "suspended_at" TIMESTAMPTZ(3),
ADD COLUMN     "suspended_reason" VARCHAR(500);

-- AlterTable
ALTER TABLE "auction_house" ADD COLUMN     "address_line" VARCHAR(200),
ADD COLUMN     "contact_email" VARCHAR(254),
ADD COLUMN     "contact_phone" VARCHAR(40),
ADD COLUMN     "cover_asset_id" UUID,
ADD COLUMN     "postal_code" VARCHAR(20);

-- AlterTable
ALTER TABLE "category" ADD COLUMN     "image_asset_id" UUID,
ADD COLUMN     "is_active" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "is_featured" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "parent_id" UUID;

-- AlterTable
ALTER TABLE "outbound_email" ADD COLUMN     "from_name" VARCHAR(120);

-- CreateTable
CREATE TABLE "platform_setting" (
    "key" VARCHAR(80) NOT NULL,
    "value" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_setting_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "house_setting" (
    "house_id" UUID NOT NULL,
    "key" VARCHAR(80) NOT NULL,
    "value" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "house_setting_pkey" PRIMARY KEY ("house_id","key")
);

-- CreateTable
CREATE TABLE "setting_change" (
    "id" UUID NOT NULL,
    "scope" VARCHAR(10) NOT NULL,
    "house_id" UUID,
    "key" VARCHAR(80) NOT NULL,
    "version" INTEGER NOT NULL,
    "previous_value" JSONB,
    "new_value" JSONB,
    "is_reset" BOOLEAN NOT NULL DEFAULT false,
    "redacted" BOOLEAN NOT NULL DEFAULT false,
    "reason" VARCHAR(500),
    "actor_user_id" UUID,
    "request_id" VARCHAR(64),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "setting_change_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commission_agreement" (
    "id" UUID NOT NULL,
    "house_id" UUID,
    "version" INTEGER NOT NULL,
    "rate_bps" INTEGER NOT NULL,
    "basis" VARCHAR(30) NOT NULL,
    "currency" CHAR(3),
    "minimum_fee_minor" BIGINT,
    "fixed_fee_minor" BIGINT,
    "effective_from" TIMESTAMPTZ(3) NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commission_agreement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_asset" (
    "id" UUID NOT NULL,
    "purpose" VARCHAR(20) NOT NULL,
    "original_filename" VARCHAR(255) NOT NULL,
    "content_type" VARCHAR(100) NOT NULL,
    "byte_size" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "original_key" VARCHAR(300) NOT NULL,
    "display_key" VARCHAR(300) NOT NULL,
    "thumb_key" VARCHAR(300) NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "uploaded_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_asset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "featured_item" (
    "id" UUID NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "house_id" UUID NOT NULL,
    "auction_id" UUID,
    "position" INTEGER NOT NULL DEFAULT 0,
    "starts_at" TIMESTAMPTZ(3),
    "ends_at" TIMESTAMPTZ(3),
    "is_visible" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "featured_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "content_block" (
    "id" UUID NOT NULL,
    "slot" VARCHAR(30) NOT NULL,
    "eyebrow_he" VARCHAR(80),
    "eyebrow_en" VARCHAR(80),
    "title_he" VARCHAR(160) NOT NULL,
    "title_en" VARCHAR(160) NOT NULL,
    "body_he" VARCHAR(600),
    "body_en" VARCHAR(600),
    "position" INTEGER NOT NULL DEFAULT 0,
    "starts_at" TIMESTAMPTZ(3),
    "ends_at" TIMESTAMPTZ(3),
    "is_visible" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_id" UUID,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "content_block_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "setting_change_scope_key_created_at_idx" ON "setting_change"("scope", "key", "created_at");

-- CreateIndex
CREATE INDEX "setting_change_house_id_created_at_idx" ON "setting_change"("house_id", "created_at");

-- CreateIndex
CREATE INDEX "commission_agreement_house_id_effective_from_idx" ON "commission_agreement"("house_id", "effective_from");

-- CreateIndex
CREATE INDEX "platform_asset_purpose_created_at_idx" ON "platform_asset"("purpose", "created_at");

-- CreateIndex
CREATE INDEX "featured_item_kind_position_idx" ON "featured_item"("kind", "position");

-- CreateIndex
CREATE INDEX "content_block_slot_position_idx" ON "content_block"("slot", "position");

-- CreateIndex
CREATE INDEX "category_parent_id_idx" ON "category"("parent_id");

-- AddForeignKey
ALTER TABLE "auction_house" ADD CONSTRAINT "auction_house_cover_asset_id_id_fkey" FOREIGN KEY ("cover_asset_id", "id") REFERENCES "media_asset"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "category" ADD CONSTRAINT "category_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "category" ADD CONSTRAINT "category_image_asset_id_fkey" FOREIGN KEY ("image_asset_id") REFERENCES "platform_asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "house_setting" ADD CONSTRAINT "house_setting_house_id_fkey" FOREIGN KEY ("house_id") REFERENCES "auction_house"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "setting_change" ADD CONSTRAINT "setting_change_house_id_fkey" FOREIGN KEY ("house_id") REFERENCES "auction_house"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commission_agreement" ADD CONSTRAINT "commission_agreement_house_id_fkey" FOREIGN KEY ("house_id") REFERENCES "auction_house"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "featured_item" ADD CONSTRAINT "featured_item_house_id_fkey" FOREIGN KEY ("house_id") REFERENCES "auction_house"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "featured_item" ADD CONSTRAINT "featured_item_auction_id_house_id_fkey" FOREIGN KEY ("auction_id", "house_id") REFERENCES "auction"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ===================================================================
-- Reviewed invariants (not expressible in Prisma)
-- ===================================================================

-- Settings: versions are positive; history scope is consistent with the house reference.
ALTER TABLE "platform_setting" ADD CONSTRAINT "platform_setting_version_check" CHECK ("version" >= 1);
ALTER TABLE "house_setting" ADD CONSTRAINT "house_setting_version_check" CHECK ("version" >= 1);
ALTER TABLE "setting_change" ADD CONSTRAINT "setting_change_scope_check" CHECK ("scope" IN ('PLATFORM', 'HOUSE') AND (("scope" = 'HOUSE') = ("house_id" IS NOT NULL)));
ALTER TABLE "setting_change" ADD CONSTRAINT "setting_change_version_check" CHECK ("version" >= 0);

-- Commission agreements: exact integer basis points, non-negative fees, fees need a currency,
-- one version number per scope (platform default = house_id NULL).
ALTER TABLE "commission_agreement" ADD CONSTRAINT "commission_agreement_rate_check" CHECK ("rate_bps" BETWEEN 0 AND 10000);
ALTER TABLE "commission_agreement" ADD CONSTRAINT "commission_agreement_basis_check" CHECK ("basis" IN ('HAMMER', 'HAMMER_PLUS_PREMIUM'));
ALTER TABLE "commission_agreement" ADD CONSTRAINT "commission_agreement_fees_check" CHECK (("minimum_fee_minor" IS NULL OR "minimum_fee_minor" >= 0) AND ("fixed_fee_minor" IS NULL OR "fixed_fee_minor" >= 0));
ALTER TABLE "commission_agreement" ADD CONSTRAINT "commission_agreement_currency_check" CHECK (("currency" IS NULL OR "currency" ~ '^[A-Z]{3}$') AND (("minimum_fee_minor" IS NULL AND "fixed_fee_minor" IS NULL) OR "currency" IS NOT NULL));
ALTER TABLE "commission_agreement" ADD CONSTRAINT "commission_agreement_version_check" CHECK ("version" >= 1);
CREATE UNIQUE INDEX "commission_agreement_house_version_key" ON "commission_agreement"("house_id", "version") WHERE "house_id" IS NOT NULL;
CREATE UNIQUE INDEX "commission_agreement_platform_version_key" ON "commission_agreement"("version") WHERE "house_id" IS NULL;

-- Platform assets.
ALTER TABLE "platform_asset" ADD CONSTRAINT "platform_asset_purpose_check" CHECK ("purpose" IN ('LOGO', 'FAVICON', 'CATEGORY_IMAGE'));

-- Featured items: the target matches the kind, schedules are ordered, one entry per target.
ALTER TABLE "featured_item" ADD CONSTRAINT "featured_item_kind_check" CHECK ("kind" IN ('AUCTION', 'HOUSE') AND (("kind" = 'AUCTION') = ("auction_id" IS NOT NULL)));
ALTER TABLE "featured_item" ADD CONSTRAINT "featured_item_schedule_check" CHECK ("starts_at" IS NULL OR "ends_at" IS NULL OR "ends_at" > "starts_at");
CREATE UNIQUE INDEX "featured_item_auction_key" ON "featured_item"("auction_id") WHERE "kind" = 'AUCTION';
CREATE UNIQUE INDEX "featured_item_house_key" ON "featured_item"("house_id") WHERE "kind" = 'HOUSE';

-- Content blocks: only slots the existing public layout renders.
ALTER TABLE "content_block" ADD CONSTRAINT "content_block_slot_check" CHECK ("slot" IN ('HOME_HERO'));
ALTER TABLE "content_block" ADD CONSTRAINT "content_block_schedule_check" CHECK ("starts_at" IS NULL OR "ends_at" IS NULL OR "ends_at" > "starts_at");

-- Categories: never their own parent (deeper cycles are refused by the API under an advisory lock).
ALTER TABLE "category" ADD CONSTRAINT "category_not_own_parent_check" CHECK ("parent_id" IS NULL OR "parent_id" <> "id");
