-- Phase 04.6: buyer account (favourites, follows, reminders, saved searches), notifications
-- (+ preferences, projector cursors, email queue), lot inquiries and measured broadcast usage.
-- Additive only: no existing table, column or row is modified.

-- CreateTable
CREATE TABLE "favorite_lot" (
    "user_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "favorite_lot_pkey" PRIMARY KEY ("user_id","lot_id")
);

-- CreateTable
CREATE TABLE "house_follow" (
    "user_id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "notify_new_auctions" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "house_follow_pkey" PRIMARY KEY ("user_id","house_id")
);

-- CreateTable
CREATE TABLE "auction_reminder" (
    "user_id" UUID NOT NULL,
    "auction_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notified_at" TIMESTAMPTZ(3),

    CONSTRAINT "auction_reminder_pkey" PRIMARY KEY ("user_id","auction_id")
);

-- CreateTable
CREATE TABLE "saved_search" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "criteria" JSONB NOT NULL,
    "alerts_enabled" BOOLEAN NOT NULL DEFAULT true,
    "last_checked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "saved_search_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "type" VARCHAR(40) NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "house_id" UUID,
    "auction_id" UUID,
    "lot_id" UUID,
    "dedupe_key" VARCHAR(200) NOT NULL,
    "read_at" TIMESTAMPTZ(3),
    "email_status" VARCHAR(10) NOT NULL DEFAULT 'NONE',
    "email_attempts" SMALLINT NOT NULL DEFAULT 0,
    "email_next_at" TIMESTAMPTZ(3),
    "email_error" VARCHAR(300),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_preference" (
    "user_id" UUID NOT NULL,
    "types" JSONB NOT NULL DEFAULT '{}',
    "live_sounds" BOOLEAN NOT NULL DEFAULT true,
    "marketing" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_preference_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "notification_cursor" (
    "name" VARCHAR(40) NOT NULL,
    "last_at" TIMESTAMPTZ(3) NOT NULL,
    "last_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_cursor_pkey" PRIMARY KEY ("name")
);

-- CreateTable
CREATE TABLE "lot_inquiry" (
    "id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "message" VARCHAR(2000) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'NEW',
    "reply" VARCHAR(4000),
    "answered_by_id" UUID,
    "answered_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lot_inquiry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "broadcast_usage_sample" (
    "id" UUID NOT NULL,
    "broadcast_id" UUID NOT NULL,
    "house_id" UUID NOT NULL,
    "sampled_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "interval_seconds" INTEGER NOT NULL,
    "viewer_count" INTEGER NOT NULL,
    "publisher_connected" BOOLEAN NOT NULL,

    CONSTRAINT "broadcast_usage_sample_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "favorite_lot_lot_id_idx" ON "favorite_lot"("lot_id");

-- CreateIndex
CREATE INDEX "favorite_lot_user_id_created_at_idx" ON "favorite_lot"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "house_follow_house_id_idx" ON "house_follow"("house_id");

-- CreateIndex
CREATE INDEX "auction_reminder_auction_id_idx" ON "auction_reminder"("auction_id");

-- CreateIndex
CREATE INDEX "saved_search_user_id_idx" ON "saved_search"("user_id");

-- CreateIndex
CREATE INDEX "saved_search_alerts_enabled_last_checked_at_idx" ON "saved_search"("alerts_enabled", "last_checked_at");

-- CreateIndex
CREATE INDEX "notification_user_id_created_at_idx" ON "notification"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "notification_email_status_email_next_at_idx" ON "notification"("email_status", "email_next_at");

-- CreateIndex
CREATE UNIQUE INDEX "notification_user_id_dedupe_key_key" ON "notification"("user_id", "dedupe_key");

-- CreateIndex
CREATE INDEX "lot_inquiry_house_id_status_created_at_idx" ON "lot_inquiry"("house_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "lot_inquiry_user_id_created_at_idx" ON "lot_inquiry"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "broadcast_usage_sample_broadcast_id_sampled_at_idx" ON "broadcast_usage_sample"("broadcast_id", "sampled_at");

-- CreateIndex
CREATE INDEX "broadcast_usage_sample_house_id_sampled_at_idx" ON "broadcast_usage_sample"("house_id", "sampled_at");

-- AddForeignKey
ALTER TABLE "favorite_lot" ADD CONSTRAINT "favorite_lot_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "favorite_lot" ADD CONSTRAINT "favorite_lot_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lot"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "house_follow" ADD CONSTRAINT "house_follow_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "house_follow" ADD CONSTRAINT "house_follow_house_id_fkey" FOREIGN KEY ("house_id") REFERENCES "auction_house"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auction_reminder" ADD CONSTRAINT "auction_reminder_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auction_reminder" ADD CONSTRAINT "auction_reminder_auction_id_fkey" FOREIGN KEY ("auction_id") REFERENCES "auction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saved_search" ADD CONSTRAINT "saved_search_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification" ADD CONSTRAINT "notification_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification" ADD CONSTRAINT "notification_house_id_fkey" FOREIGN KEY ("house_id") REFERENCES "auction_house"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification" ADD CONSTRAINT "notification_auction_id_fkey" FOREIGN KEY ("auction_id") REFERENCES "auction"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification" ADD CONSTRAINT "notification_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lot"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preference" ADD CONSTRAINT "notification_preference_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot_inquiry" ADD CONSTRAINT "lot_inquiry_house_id_fkey" FOREIGN KEY ("house_id") REFERENCES "auction_house"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot_inquiry" ADD CONSTRAINT "lot_inquiry_lot_id_house_id_fkey" FOREIGN KEY ("lot_id", "house_id") REFERENCES "lot"("id", "house_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot_inquiry" ADD CONSTRAINT "lot_inquiry_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot_inquiry" ADD CONSTRAINT "lot_inquiry_answered_by_id_fkey" FOREIGN KEY ("answered_by_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "broadcast_usage_sample" ADD CONSTRAINT "broadcast_usage_sample_broadcast_id_house_id_fkey" FOREIGN KEY ("broadcast_id", "house_id") REFERENCES "broadcast_session"("id", "house_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Invariants Prisma cannot model.
ALTER TABLE "lot_inquiry" ADD CONSTRAINT "lot_inquiry_status_check" CHECK ("status" IN ('NEW', 'ANSWERED', 'CLOSED'));
ALTER TABLE "lot_inquiry" ADD CONSTRAINT "lot_inquiry_message_check" CHECK (length(btrim("message")) > 0);
ALTER TABLE "notification" ADD CONSTRAINT "notification_email_status_check" CHECK ("email_status" IN ('NONE', 'PENDING', 'SENT', 'FAILED', 'SKIPPED'));
ALTER TABLE "saved_search" ADD CONSTRAINT "saved_search_name_check" CHECK (length(btrim("name")) > 0);
ALTER TABLE "saved_search" ADD CONSTRAINT "saved_search_criteria_check" CHECK (jsonb_typeof("criteria") = 'object');
ALTER TABLE "broadcast_usage_sample" ADD CONSTRAINT "broadcast_usage_sample_values_check" CHECK ("interval_seconds" >= 0 AND "viewer_count" >= 0);