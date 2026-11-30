-- Phase 03 — auction engine, part 1: execution-state enum values.
--
-- Reviewed by hand. Enum values are added in their own migration because PostgreSQL does not
-- allow a newly added enum value to be used inside the transaction that added it.
-- Existing rows are untouched: every current value keeps its meaning.
--
--  auction_run_state: UPCOMING (= pending) · PRE_BIDDING (new) · OPEN (= running) · PAUSED ·
--                     CLOSED (= completed) · CANCELLED (new)
--  lot_status:        QUEUED (= pending) · PRE_BIDDING (new) · OPEN · PAUSED · CLOSING (new) ·
--                     SOLD · UNSOLD · WITHDRAWN · CANCELLED (new)

ALTER TYPE "auction_run_state" ADD VALUE IF NOT EXISTS 'PRE_BIDDING' AFTER 'UPCOMING';
ALTER TYPE "auction_run_state" ADD VALUE IF NOT EXISTS 'CANCELLED' AFTER 'CLOSED';

ALTER TYPE "lot_status" ADD VALUE IF NOT EXISTS 'PRE_BIDDING' AFTER 'QUEUED';
ALTER TYPE "lot_status" ADD VALUE IF NOT EXISTS 'CLOSING' AFTER 'PAUSED';
ALTER TYPE "lot_status" ADD VALUE IF NOT EXISTS 'CANCELLED' AFTER 'WITHDRAWN';
