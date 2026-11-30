-- Phase 03 — part 3: renames the constraints/indexes of part 2 to Prisma's naming convention
-- so that `prisma migrate diff` reports no drift. Generated with migrate diff and reviewed:
-- it contains only RENAME statements (no data or behaviour change).

-- RenameForeignKey
ALTER TABLE "administrative_correction" RENAME CONSTRAINT "administrative_correction_actor_fkey" TO "administrative_correction_actor_user_id_fkey";

-- RenameForeignKey
ALTER TABLE "administrative_correction" RENAME CONSTRAINT "administrative_correction_auction_fkey" TO "administrative_correction_auction_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "administrative_correction" RENAME CONSTRAINT "administrative_correction_command_fkey" TO "administrative_correction_command_id_fkey";

-- RenameForeignKey
ALTER TABLE "administrative_correction" RENAME CONSTRAINT "administrative_correction_event_fkey" TO "administrative_correction_event_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "administrative_correction" RENAME CONSTRAINT "administrative_correction_lot_fkey" TO "administrative_correction_lot_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "auction_award" RENAME CONSTRAINT "auction_award_auction_fkey" TO "auction_award_auction_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "auction_award" RENAME CONSTRAINT "auction_award_bid_fkey" TO "auction_award_winning_bid_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "auction_award" RENAME CONSTRAINT "auction_award_event_fkey" TO "auction_award_closure_event_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "auction_award" RENAME CONSTRAINT "auction_award_lot_fkey" TO "auction_award_lot_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "auction_award" RENAME CONSTRAINT "auction_award_rule_fkey" TO "auction_award_rule_version_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "auction_award" RENAME CONSTRAINT "auction_award_voided_fkey" TO "auction_award_voided_by_correction_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "auction_award" RENAME CONSTRAINT "auction_award_winner_fkey" TO "auction_award_winner_bidder_id_fkey";

-- RenameForeignKey
ALTER TABLE "auction_command" RENAME CONSTRAINT "auction_command_actor_fkey" TO "auction_command_actor_user_id_fkey";

-- RenameForeignKey
ALTER TABLE "auction_command" RENAME CONSTRAINT "auction_command_auction_fkey" TO "auction_command_auction_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "auction_command" RENAME CONSTRAINT "auction_command_lot_fkey" TO "auction_command_lot_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "auction_event" RENAME CONSTRAINT "auction_event_auction_fkey" TO "auction_event_auction_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "auction_event" RENAME CONSTRAINT "auction_event_lot_fkey" TO "auction_event_lot_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "auction_execution" RENAME CONSTRAINT "auction_execution_auction_fkey" TO "auction_execution_auction_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "auction_execution" RENAME CONSTRAINT "auction_execution_rule_fkey" TO "auction_execution_rule_version_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "auction_rule_version" RENAME CONSTRAINT "auction_rule_version_auction_fkey" TO "auction_rule_version_auction_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "auction_rule_version" RENAME CONSTRAINT "auction_rule_version_schedule_fkey" TO "auction_rule_version_increment_schedule_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "bid" RENAME CONSTRAINT "bid_auction_fkey" TO "bid_auction_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "bid" RENAME CONSTRAINT "bid_bidder_fkey" TO "bid_bidder_id_fkey";

-- RenameForeignKey
ALTER TABLE "bid" RENAME CONSTRAINT "bid_command_fkey" TO "bid_command_id_fkey";

-- RenameForeignKey
ALTER TABLE "bid" RENAME CONSTRAINT "bid_instruction_fkey" TO "bid_proxy_instruction_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "bid" RENAME CONSTRAINT "bid_lot_fkey" TO "bid_lot_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "bid" RENAME CONSTRAINT "bid_rule_fkey" TO "bid_rule_version_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "bid" RENAME CONSTRAINT "bid_voided_fkey" TO "bid_voided_by_correction_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "bid_increment_band" RENAME CONSTRAINT "bid_increment_band_schedule_fkey" TO "bid_increment_band_schedule_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "bidder_exposure" RENAME CONSTRAINT "bidder_exposure_auction_fkey" TO "bidder_exposure_auction_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "bidder_exposure" RENAME CONSTRAINT "bidder_exposure_bidder_fkey" TO "bidder_exposure_bidder_id_fkey";

-- RenameForeignKey
ALTER TABLE "lot_bidding_state" RENAME CONSTRAINT "lot_bidding_state_auction_fkey" TO "lot_bidding_state_auction_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "lot_bidding_state" RENAME CONSTRAINT "lot_bidding_state_bid_fkey" TO "lot_bidding_state_leading_bid_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "lot_bidding_state" RENAME CONSTRAINT "lot_bidding_state_leader_fkey" TO "lot_bidding_state_leader_bidder_id_fkey";

-- RenameForeignKey
ALTER TABLE "lot_bidding_state" RENAME CONSTRAINT "lot_bidding_state_lot_fkey" TO "lot_bidding_state_lot_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "outbox_message" RENAME CONSTRAINT "outbox_message_event_fkey" TO "outbox_message_event_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "proxy_instruction" RENAME CONSTRAINT "proxy_instruction_auction_fkey" TO "proxy_instruction_auction_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "proxy_instruction" RENAME CONSTRAINT "proxy_instruction_bidder_fkey" TO "proxy_instruction_bidder_id_fkey";

-- RenameForeignKey
ALTER TABLE "proxy_instruction" RENAME CONSTRAINT "proxy_instruction_command_fkey" TO "proxy_instruction_created_command_id_fkey";

-- RenameForeignKey
ALTER TABLE "proxy_instruction" RENAME CONSTRAINT "proxy_instruction_lot_fkey" TO "proxy_instruction_lot_id_house_id_fkey";

-- RenameForeignKey
ALTER TABLE "proxy_instruction_history" RENAME CONSTRAINT "proxy_instruction_history_command_fkey" TO "proxy_instruction_history_command_id_fkey";

-- RenameForeignKey
ALTER TABLE "proxy_instruction_history" RENAME CONSTRAINT "proxy_instruction_history_instruction_fkey" TO "proxy_instruction_history_instruction_id_house_id_fkey";

-- RenameIndex
ALTER INDEX "administrative_correction_auction_idx" RENAME TO "administrative_correction_auction_id_created_at_idx";

-- RenameIndex
ALTER INDEX "auction_award_auction_id_idx" RENAME TO "auction_award_auction_id_closed_at_idx";

-- RenameIndex
ALTER INDEX "auction_award_winner_idx" RENAME TO "auction_award_winner_bidder_id_idx";

-- RenameIndex
ALTER INDEX "auction_command_auction_id_status_idx" RENAME TO "auction_command_auction_id_status_received_at_idx";

-- RenameIndex
ALTER INDEX "bid_increment_schedule_house_id_idx" RENAME TO "bid_increment_schedule_house_id_created_at_idx";

-- RenameIndex
ALTER INDEX "lot_bidding_state_auction_leader_idx" RENAME TO "lot_bidding_state_auction_id_leader_bidder_id_idx";

-- RenameIndex
ALTER INDEX "outbox_message_partition_idx" RENAME TO "outbox_message_partition_key_sequence_idx";

-- RenameIndex
ALTER INDEX "proxy_instruction_auction_bidder_idx" RENAME TO "proxy_instruction_auction_id_bidder_id_status_idx";

-- RenameIndex
ALTER INDEX "proxy_instruction_history_instruction_idx" RENAME TO "proxy_instruction_history_instruction_id_occurred_at_idx";

