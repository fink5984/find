import { Module } from "@nestjs/common";
import { BidderController, EngineHealthController, ManageEngineController, MyBiddingController, PublicBiddingController, RefResolver } from "./api/engine.controllers.js";
import { BidRateLimiter } from "./api/rate-limit.js";
import { CommandProcessor } from "./application/command-processor.js";
import { AuctionEngineService } from "./application/engine.service.js";
import { EngineMetrics } from "./application/metrics.js";
import { OutboxSignal } from "./application/outbox-signal.js";
import { EngineQueries } from "./application/queries.service.js";
import { RulesService } from "./application/rules.service.js";
import { OutboxDispatcher, PgNotifyPublisher } from "./events/outbox.dispatcher.js";
import { RealtimeHub } from "./events/realtime.hub.js";

/**
 * Auction engine (package 03): a domain module of the modular monolith.
 *   domain/          pure, deterministic rules (money, increments, resolution, state machines)
 *   infrastructure/  PostgreSQL locking + persistence (the only authoritative store)
 *   application/     command processing (idempotency, transactions, retries), rules, queries
 *   events/          transactional outbox dispatcher + realtime fan-out (LISTEN/NOTIFY → SSE)
 *   api/             HTTP controllers (public, bidder, staff, platform health)
 */
@Module({
  controllers: [PublicBiddingController, BidderController, MyBiddingController, ManageEngineController, EngineHealthController],
  providers: [RefResolver, BidRateLimiter, CommandProcessor, AuctionEngineService, EngineMetrics, OutboxSignal, EngineQueries, RulesService, OutboxDispatcher, PgNotifyPublisher, RealtimeHub],
  exports: [AuctionEngineService, RulesService, EngineQueries, OutboxDispatcher, RealtimeHub, EngineMetrics, RefResolver, BidRateLimiter],
})
export class AuctionEngineModule {}
