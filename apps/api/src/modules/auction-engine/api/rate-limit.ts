import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import { ApiException } from "../../../common/errors.js";
import { APP_CONFIG, type AppConfig } from "../../../config/app-config.js";

/**
 * Per-actor bid-command budget (sliding one-minute window, per API instance) in addition to the
 * global per-IP throttler. Rejects with RATE_LIMITED (429) before the command reaches the engine,
 * so a rate-limited command is never silently dropped and never recorded as a bid rejection.
 * Per-instance counters are an approximation across several instances (documented); the shared
 * Redis-backed limiter is a production-readiness item.
 */
@Injectable()
export class BidRateLimiter {
  private readonly windows = new Map<string, number[]>();

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  consume(actorId: string, now = Date.now()): void {
    if (!this.config.rateLimitEnabled) return;
    const limit = this.config.engine.bidCommandsPerMinute;
    const recent = (this.windows.get(actorId) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= limit) {
      this.windows.set(actorId, recent);
      throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, "RATE_LIMITED", "RATE_LIMITED");
    }
    recent.push(now);
    this.windows.set(actorId, recent);
    if (this.windows.size > 100_000) this.windows.clear();
  }
}
