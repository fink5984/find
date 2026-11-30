-- CreateEnum
CREATE TYPE "content_rights_status" AS ENUM ('UNVERIFIED', 'AUTHORIZED', 'RESTRICTED', 'REVOKED');

-- CreateEnum
CREATE TYPE "external_result_status" AS ENUM ('SOLD', 'UNSOLD', 'WITHDRAWN', 'CANCELLED', 'RESULT_UNKNOWN');

-- CreateEnum
CREATE TYPE "sold_price_basis" AS ENUM ('HAMMER', 'HAMMER_PLUS_PREMIUM', 'UNSPECIFIED');

-- CreateEnum
CREATE TYPE "historical_import_status" AS ENUM ('RUNNING', 'COMPLETED', 'COMPLETED_WITH_ERRORS', 'FAILED', 'INTERRUPTED', 'BLOCKED');

-- AlterTable
ALTER TABLE "auction" ADD COLUMN     "import_batch_id" UUID,
ADD COLUMN     "imported_at" TIMESTAMPTZ(3),
ADD COLUMN     "is_external_historical" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "last_synced_at" TIMESTAMPTZ(3),
ADD COLUMN     "source_auction_id" VARCHAR(80),
ADD COLUMN     "source_content" JSONB,
ADD COLUMN     "source_data_hash" CHAR(64),
ADD COLUMN     "source_house_id" VARCHAR(80),
ADD COLUMN     "source_provider" VARCHAR(40),
ADD COLUMN     "source_url" VARCHAR(500);

-- AlterTable
ALTER TABLE "auction_house" ADD COLUMN     "import_batch_id" UUID,
ADD COLUMN     "imported_at" TIMESTAMPTZ(3),
ADD COLUMN     "is_external_historical" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "last_synced_at" TIMESTAMPTZ(3),
ADD COLUMN     "rights_reference" VARCHAR(500),
ADD COLUMN     "rights_status" "content_rights_status",
ADD COLUMN     "source_content" JSONB,
ADD COLUMN     "source_data_hash" CHAR(64),
ADD COLUMN     "source_house_id" VARCHAR(80),
ADD COLUMN     "source_provider" VARCHAR(40),
ADD COLUMN     "source_url" VARCHAR(500);

-- AlterTable
ALTER TABLE "lot" ADD COLUMN     "bid_count" INTEGER,
ADD COLUMN     "import_batch_id" UUID,
ADD COLUMN     "imported_at" TIMESTAMPTZ(3),
ADD COLUMN     "is_external_historical" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "last_synced_at" TIMESTAMPTZ(3),
ADD COLUMN     "result_status" "external_result_status",
ADD COLUMN     "sold_at" TIMESTAMPTZ(3),
ADD COLUMN     "sold_price_basis" "sold_price_basis",
ADD COLUMN     "sold_price_minor" BIGINT,
ADD COLUMN     "source_auction_id" VARCHAR(80),
ADD COLUMN     "source_content" JSONB,
ADD COLUMN     "source_data_hash" CHAR(64),
ADD COLUMN     "source_house_id" VARCHAR(80),
ADD COLUMN     "source_lot_id" VARCHAR(80),
ADD COLUMN     "source_provider" VARCHAR(40),
ADD COLUMN     "source_url" VARCHAR(500);

-- AlterTable
ALTER TABLE "media_asset" ADD COLUMN     "import_batch_id" UUID,
ADD COLUMN     "source_url" VARCHAR(1000);

-- CreateTable
CREATE TABLE "historical_import_job" (
    "id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "command" VARCHAR(40) NOT NULL,
    "source_provider" VARCHAR(40) NOT NULL,
    "house_codes" TEXT[],
    "dry_run" BOOLEAN NOT NULL DEFAULT false,
    "status" "historical_import_status" NOT NULL DEFAULT 'RUNNING',
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),
    "auctions_discovered" INTEGER NOT NULL DEFAULT 0,
    "auctions_imported" INTEGER NOT NULL DEFAULT 0,
    "lots_discovered" INTEGER NOT NULL DEFAULT 0,
    "lots_imported" INTEGER NOT NULL DEFAULT 0,
    "results_imported" INTEGER NOT NULL DEFAULT 0,
    "images_imported" INTEGER NOT NULL DEFAULT 0,
    "images_failed" INTEGER NOT NULL DEFAULT 0,
    "records_skipped" INTEGER NOT NULL DEFAULT 0,
    "duplicates_prevented" INTEGER NOT NULL DEFAULT 0,
    "bytes_stored" BIGINT NOT NULL DEFAULT 0,
    "checkpoint" JSONB,
    "rights_blockers" JSONB,
    "error" VARCHAR(2000),

    CONSTRAINT "historical_import_job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "historical_import_issue" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "kind" VARCHAR(12) NOT NULL,
    "source_ref" VARCHAR(300) NOT NULL,
    "code" VARCHAR(60) NOT NULL,
    "message" VARCHAR(1000) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "resolved_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "historical_import_issue_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "historical_import_job_batch_id_started_at_idx" ON "historical_import_job"("batch_id", "started_at");

-- CreateIndex
CREATE INDEX "historical_import_job_status_started_at_idx" ON "historical_import_job"("status", "started_at");

-- CreateIndex
CREATE INDEX "historical_import_issue_batch_id_kind_resolved_at_idx" ON "historical_import_issue"("batch_id", "kind", "resolved_at");

-- CreateIndex
CREATE INDEX "historical_import_issue_source_ref_idx" ON "historical_import_issue"("source_ref");

-- CreateIndex
CREATE INDEX "auction_import_batch_id_idx" ON "auction"("import_batch_id");

-- CreateIndex
CREATE UNIQUE INDEX "auction_source_provider_source_house_id_source_auction_id_key" ON "auction"("source_provider", "source_house_id", "source_auction_id");

-- CreateIndex
CREATE UNIQUE INDEX "auction_house_source_provider_source_house_id_key" ON "auction_house"("source_provider", "source_house_id");

-- CreateIndex
CREATE INDEX "lot_import_batch_id_idx" ON "lot"("import_batch_id");

-- CreateIndex
CREATE UNIQUE INDEX "lot_source_provider_source_house_id_source_auction_id_sourc_key" ON "lot"("source_provider", "source_house_id", "source_auction_id", "source_lot_id");

-- CreateIndex
CREATE INDEX "media_asset_house_id_sha256_idx" ON "media_asset"("house_id", "sha256");

-- CreateIndex
CREATE INDEX "media_asset_import_batch_id_idx" ON "media_asset"("import_batch_id");

-- AddForeignKey
ALTER TABLE "historical_import_issue" ADD CONSTRAINT "historical_import_issue_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "historical_import_job"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Hand-written invariants (reviewed). Historical records are provenance-complete
-- and permanently CLOSED: they can never open, take registrations or bids.
-- ---------------------------------------------------------------------------
ALTER TABLE "auction_house" ADD CONSTRAINT "auction_house_historical_source_chk"
  CHECK (NOT "is_external_historical" OR ("source_provider" IS NOT NULL AND "source_house_id" IS NOT NULL AND "rights_status" IS NOT NULL));

ALTER TABLE "auction" ADD CONSTRAINT "auction_historical_closed_chk"
  CHECK (NOT "is_external_historical" OR ("run_state" = 'CLOSED' AND "source_provider" IS NOT NULL AND "source_house_id" IS NOT NULL AND "source_auction_id" IS NOT NULL));

ALTER TABLE "lot" ADD CONSTRAINT "lot_historical_source_chk"
  CHECK (NOT "is_external_historical" OR ("source_provider" IS NOT NULL AND "source_house_id" IS NOT NULL AND "source_auction_id" IS NOT NULL AND "source_lot_id" IS NOT NULL AND "result_status" IS NOT NULL));
ALTER TABLE "lot" ADD CONSTRAINT "lot_sold_price_chk"
  CHECK ("sold_price_minor" IS NULL OR ("sold_price_minor" >= 0 AND "result_status" = 'SOLD'));
ALTER TABLE "lot" ADD CONSTRAINT "lot_sold_price_basis_chk"
  CHECK (("sold_price_minor" IS NULL) = ("sold_price_basis" IS NULL));
ALTER TABLE "lot" ADD CONSTRAINT "lot_bid_count_chk" CHECK ("bid_count" IS NULL OR "bid_count" >= 0);

ALTER TABLE "auction_house" ADD CONSTRAINT "auction_house_source_url_chk" CHECK ("source_url" IS NULL OR "source_url" ~ '^https://');
ALTER TABLE "auction" ADD CONSTRAINT "auction_source_url_chk" CHECK ("source_url" IS NULL OR "source_url" ~ '^https://');
ALTER TABLE "lot" ADD CONSTRAINT "lot_source_url_chk" CHECK ("source_url" IS NULL OR "source_url" ~ '^https://');

-- One stored asset per source image URL within a house (idempotent media import).
CREATE UNIQUE INDEX "media_asset_house_source_url_key" ON "media_asset" ("house_id", "source_url") WHERE "source_url" IS NOT NULL;
