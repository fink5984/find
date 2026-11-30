-- CreateEnum
CREATE TYPE "publication_status" AS ENUM ('DRAFT', 'PUBLISHED');

-- CreateEnum
CREATE TYPE "auction_status" AS ENUM ('DRAFT', 'PUBLISHED', 'OPEN', 'PAUSED', 'CLOSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "auction_format" AS ENUM ('LIVE', 'TIMED');

-- CreateEnum
CREATE TYPE "lot_status" AS ENUM ('QUEUED', 'OPEN', 'PAUSED', 'SOLD', 'UNSOLD', 'WITHDRAWN');

-- CreateTable
CREATE TABLE "auction_house" (
    "id" UUID NOT NULL,
    "slug" VARCHAR(80) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "description" TEXT,
    "city" VARCHAR(120),
    "country_code" CHAR(2),
    "timezone" VARCHAR(64) NOT NULL,
    "website_url" VARCHAR(300),
    "publication_status" "publication_status" NOT NULL DEFAULT 'DRAFT',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "auction_house_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "category" (
    "id" UUID NOT NULL,
    "slug" VARCHAR(80) NOT NULL,
    "name_he" VARCHAR(120) NOT NULL,
    "name_en" VARCHAR(120) NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auction" (
    "id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "slug" VARCHAR(80) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "format" "auction_format" NOT NULL,
    "status" "auction_status" NOT NULL DEFAULT 'DRAFT',
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3),
    "timezone" VARCHAR(64) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "location" VARCHAR(200),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "auction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lot" (
    "id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "auction_id" UUID NOT NULL,
    "lot_number" VARCHAR(8) NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "title" VARCHAR(250) NOT NULL,
    "description" TEXT,
    "category_id" UUID,
    "starting_price_minor" BIGINT NOT NULL,
    "estimate_low_minor" BIGINT,
    "estimate_high_minor" BIGINT,
    "status" "lot_status" NOT NULL DEFAULT 'QUEUED',
    "publication_status" "publication_status" NOT NULL DEFAULT 'DRAFT',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "lot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lot_image" (
    "id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "storage_key" VARCHAR(300) NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "alt_text" VARCHAR(300),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lot_image_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "auction_house_slug_key" ON "auction_house"("slug");

-- CreateIndex
CREATE INDEX "auction_house_publication_status_name_idx" ON "auction_house"("publication_status", "name");

-- CreateIndex
CREATE UNIQUE INDEX "category_slug_key" ON "category"("slug");

-- CreateIndex
CREATE INDEX "auction_status_starts_at_idx" ON "auction"("status", "starts_at");

-- CreateIndex
CREATE INDEX "auction_house_id_starts_at_idx" ON "auction"("house_id", "starts_at");

-- CreateIndex
CREATE UNIQUE INDEX "auction_house_id_slug_key" ON "auction"("house_id", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "auction_id_house_id_key" ON "auction"("id", "house_id");

-- CreateIndex
CREATE INDEX "lot_house_id_idx" ON "lot"("house_id");

-- CreateIndex
CREATE INDEX "lot_category_id_idx" ON "lot"("category_id");

-- CreateIndex
CREATE INDEX "lot_publication_status_auction_id_sort_order_idx" ON "lot"("publication_status", "auction_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "lot_auction_id_lot_number_key" ON "lot"("auction_id", "lot_number");

-- CreateIndex
CREATE UNIQUE INDEX "lot_auction_id_sort_order_key" ON "lot"("auction_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "lot_id_house_id_key" ON "lot"("id", "house_id");

-- CreateIndex
CREATE INDEX "lot_image_house_id_idx" ON "lot_image"("house_id");

-- CreateIndex
CREATE UNIQUE INDEX "lot_image_lot_id_position_key" ON "lot_image"("lot_id", "position");

-- AddForeignKey
ALTER TABLE "auction" ADD CONSTRAINT "auction_house_id_fkey" FOREIGN KEY ("house_id") REFERENCES "auction_house"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot" ADD CONSTRAINT "lot_house_id_fkey" FOREIGN KEY ("house_id") REFERENCES "auction_house"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot" ADD CONSTRAINT "lot_auction_id_house_id_fkey" FOREIGN KEY ("auction_id", "house_id") REFERENCES "auction"("id", "house_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot" ADD CONSTRAINT "lot_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "category"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot_image" ADD CONSTRAINT "lot_image_house_id_fkey" FOREIGN KEY ("house_id") REFERENCES "auction_house"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot_image" ADD CONSTRAINT "lot_image_lot_id_house_id_fkey" FOREIGN KEY ("lot_id", "house_id") REFERENCES "lot"("id", "house_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written CHECK constraints (reviewed; Prisma does not model CHECKs).
-- They enforce invariants the API also validates, so bad data cannot enter
-- through seeds, imports or future admin tools.
-- ---------------------------------------------------------------------------

-- Slugs: lower-case kebab-case.
ALTER TABLE "auction_house" ADD CONSTRAINT "auction_house_slug_format_chk" CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
ALTER TABLE "auction" ADD CONSTRAINT "auction_slug_format_chk" CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
ALTER TABLE "category" ADD CONSTRAINT "category_slug_format_chk" CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$');

-- ISO codes.
ALTER TABLE "auction_house" ADD CONSTRAINT "auction_house_country_code_chk" CHECK ("country_code" IS NULL OR "country_code" ~ '^[A-Z]{2}$');
ALTER TABLE "auction" ADD CONSTRAINT "auction_currency_chk" CHECK ("currency" ~ '^[A-Z]{3}$');

-- Timed auctions need an end; an end must follow the start.
ALTER TABLE "auction" ADD CONSTRAINT "auction_ends_after_start_chk" CHECK ("ends_at" IS NULL OR "ends_at" > "starts_at");
ALTER TABLE "auction" ADD CONSTRAINT "auction_timed_has_end_chk" CHECK ("format" <> 'TIMED' OR "ends_at" IS NOT NULL);

-- Lot numbers: digits with optional 1-2 letter upper-case suffix (e.g. 24, 24A).
ALTER TABLE "lot" ADD CONSTRAINT "lot_number_format_chk" CHECK ("lot_number" ~ '^[0-9]{1,6}[A-Z]{0,2}$');
ALTER TABLE "lot" ADD CONSTRAINT "lot_sort_order_chk" CHECK ("sort_order" >= 0);

-- Money: non-negative minor units; estimate range ordered.
ALTER TABLE "lot" ADD CONSTRAINT "lot_starting_price_chk" CHECK ("starting_price_minor" >= 0);
ALTER TABLE "lot" ADD CONSTRAINT "lot_estimate_low_chk" CHECK ("estimate_low_minor" IS NULL OR "estimate_low_minor" >= 0);
ALTER TABLE "lot" ADD CONSTRAINT "lot_estimate_range_chk" CHECK ("estimate_low_minor" IS NULL OR "estimate_high_minor" IS NULL OR "estimate_low_minor" <= "estimate_high_minor");

-- Images.
ALTER TABLE "lot_image" ADD CONSTRAINT "lot_image_position_chk" CHECK ("position" >= 0);
ALTER TABLE "lot_image" ADD CONSTRAINT "lot_image_dimensions_chk" CHECK ("width" > 0 AND "height" > 0);
ALTER TABLE "lot_image" ADD CONSTRAINT "lot_image_storage_key_chk" CHECK ("storage_key" !~ '(^/|\.\.|://)');
