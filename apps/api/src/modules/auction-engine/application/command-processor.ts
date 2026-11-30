/**
 * Transactional command processor: idempotency, bounded retries, backpressure, durable rejections.
 *
 *   validate key → acquire gate slot → BEGIN (READ COMMITTED, lock/statement timeouts)
 *     → INSERT auction_command … ON CONFLICT DO NOTHING   (a concurrent duplicate waits here until
 *       the first commits, then reads its committed result)
 *     → SAVEPOINT → handler (locks, validation, state changes, events, outbox)
 *         · business Rejection → ROLLBACK TO SAVEPOINT, record REJECTED outcome
 *     → UPDATE auction_command with the outcome → COMMIT → return the committed result
 *
 * A response is returned only after COMMIT. Transient database conflicts (deadlock, lock or
 * statement timeout, serialization failure, lost connection) roll the whole transaction back and
 * are retried at most MAX_ATTEMPTS times with jittered backoff; then TEMPORARY_FAILURE (503).
 * The idempotency record is durable, so a client retry after a lost response returns the
 * original committed outcome and never creates a second bid.
 */
import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import type { BiddingErrorCode } from "@find/contracts";
import { Prisma } from "@find/db";
import { ApiException } from "../../../common/errors.js";
import { JsonLogger } from "../../../common/logger.js";
import { APP_CONFIG, type AppConfig } from "../../../config/app-config.js";
import { PrismaService } from "../../../database/prisma.service.js";
import { httpStatusFor, Rejection } from "../domain/rejection.js";
import { dbErrorLabel, isTransientDbError } from "../infrastructure/db-errors.js";
import { payloadHash, uuidv7 } from "../infrastructure/ids.js";
import type { Tx } from "../infrastructure/engine.repository.js";
import { EngineMetrics } from "./metrics.js";
import { OutboxSignal } from "./outbox-signal.js";

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,100}$/;
const MAX_ATTEMPTS = 3;

export interface CommandSpec {
  houseId: string;
  auctionId: string;
  lotId: string | null;
  actorUserId: string;
  commandType: string;
  idempotencyKey: string;
  /** Everything that defines the command's meaning (hashed for idempotency). */
  payload: unknown;
  correlationId: string | null;
}

export interface CommandContext {
  id: string;
  receivedAt: Date;
  spec: CommandSpec;
  /** Set by handlers that wrote events, so the dispatcher is woken after commit. */
  wroteEvents: boolean;
}

export interface CommandResult<R> {
  commandId: string;
  status: "ACCEPTED" | "REJECTED";
  code: BiddingErrorCode | null;
  httpStatus: number;
  response: R;
  replayed: boolean;
}

/** Bounded concurrency + bounded queue per instance (resource-exhaustion protection). */
class Gate {
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  constructor(
    private readonly max: number,
    private readonly maxQueue: number,
  ) {}
  async acquire(timeoutMs: number): Promise<boolean> {
    if (this.active < this.max) {
      this.active++;
      return true;
    }
    if (this.waiting.length >= this.maxQueue) return false;
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        const i = this.waiting.indexOf(grant);
        if (i >= 0) this.waiting.splice(i, 1);
        resolve(false);
      }, timeoutMs);
      const grant = () => {
        clearTimeout(timer);
        this.active++;
        resolve(true);
      };
      this.waiting.push(grant);
    });
  }
  release(): void {
    this.active--;
    const next = this.waiting.shift();
    if (next) next();
  }
}

@Injectable()
export class CommandProcessor {
  private readonly gate: Gate;

  constructor(
    private readonly prisma: PrismaService,
    private readonly metrics: EngineMetrics,
    private readonly logger: JsonLogger,
    private readonly outbox: OutboxSignal,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    this.gate = new Gate(config.engine.maxConcurrentCommands, config.engine.maxQueuedCommands);
  }

  async run<R>(spec: CommandSpec, handler: (tx: Tx, cmd: CommandContext) => Promise<R>, onReject: (tx: Tx, rejection: Rejection, cmd: CommandContext) => Promise<R>): Promise<CommandResult<R>> {
    if (!IDEMPOTENCY_KEY_PATTERN.test(spec.idempotencyKey)) throw new ApiException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Request validation failed", [{ field: "idempotencyKey", issue: "INVALID_IDEMPOTENCY_KEY" }]);
    this.metrics.received(spec.commandType);
    const hash = payloadHash({ type: spec.commandType, lotId: spec.lotId, payload: spec.payload });
    const started = performance.now();
    const receivedAt = new Date();

    if (!(await this.gate.acquire(this.config.engine.queueTimeoutMs))) {
      this.metrics.gateRejections++;
      throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "TEMPORARY_FAILURE", "TEMPORARY_FAILURE");
    }
    try {
      for (let attempt = 1; ; attempt++) {
        const cmd: CommandContext = { id: uuidv7(), receivedAt, spec, wroteEvents: false };
        try {
          const txStarted = performance.now();
          const result = await this.prisma.client.$transaction(
            async (tx) => {
              // One round trip for both transaction-local timeouts.
              await tx.$queryRaw`SELECT set_config('lock_timeout', ${`${this.config.engine.lockTimeoutMs}ms`}, true), set_config('statement_timeout', ${`${this.config.engine.statementTimeoutMs}ms`}, true)`;
              const lockStarted = performance.now();
              const inserted = await tx.$queryRaw<{ id: string }[]>`
                INSERT INTO auction_command (id, house_id, auction_id, lot_id, actor_user_id, command_type, idempotency_key, payload_hash, status, correlation_id, received_at)
                VALUES (${cmd.id}::uuid, ${spec.houseId}::uuid, ${spec.auctionId}::uuid, ${spec.lotId}::uuid, ${spec.actorUserId}::uuid, ${spec.commandType}, ${spec.idempotencyKey}, ${hash}, 'PENDING', ${spec.correlationId}, ${receivedAt})
                ON CONFLICT (actor_user_id, auction_id, idempotency_key) DO NOTHING
                RETURNING id`;
              this.metrics.lockWaitMs.add(performance.now() - lockStarted);
              if (inserted.length === 0) return { kind: "replay" as const };

              await tx.$executeRawUnsafe("SAVEPOINT engine_command");
              let status: "ACCEPTED" | "REJECTED" = "ACCEPTED";
              let code: BiddingErrorCode | null = null;
              let response: R;
              try {
                response = await handler(tx, cmd);
              } catch (error) {
                if (!(error instanceof Rejection)) throw error;
                await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT engine_command");
                cmd.wroteEvents = false;
                status = "REJECTED";
                code = error.code;
                response = await onReject(tx, error, cmd);
              }
              const httpStatus = status === "ACCEPTED" ? 200 : httpStatusFor(code!);
              await tx.$executeRaw`
                UPDATE auction_command SET status = ${status}::auction_command_status, rejection_code = ${code}, http_status = ${httpStatus},
                       response = ${JSON.stringify(response)}::jsonb, completed_at = clock_timestamp(),
                       duration_ms = ${Math.round(performance.now() - started)}
                 WHERE id = ${cmd.id}::uuid`;
              return { kind: "done" as const, status, code, httpStatus, response };
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: this.config.engine.queueTimeoutMs, timeout: this.config.engine.transactionTimeoutMs },
          );
          this.metrics.transactionMs.add(performance.now() - txStarted);

          if (result.kind === "replay") return await this.replay<R>(spec, hash, started);
          if (result.status === "ACCEPTED") this.metrics.accepted++;
          else this.metrics.rejection(result.code!);
          if (cmd.wroteEvents) this.outbox.kick();
          const latency = performance.now() - started;
          this.metrics.commandLatencyMs.add(latency);
          this.logger.event("info", "engine_command", { requestId: spec.correlationId, commandType: spec.commandType, outcome: result.status, code: result.code, attempt, durationMs: Math.round(latency) });
          return { commandId: cmd.id, status: result.status, code: result.code, httpStatus: result.httpStatus, response: result.response, replayed: false };
        } catch (error) {
          if (error instanceof ApiException) throw error;
          if (isTransientDbError(error) && attempt < MAX_ATTEMPTS) {
            this.metrics.retries++;
            await new Promise((r) => setTimeout(r, 5 * 2 ** attempt + Math.random() * 20));
            continue;
          }
          const label = dbErrorLabel(error);
          this.metrics.failure(isTransientDbError(error) ? `transient:${label}` : `error:${label}`);
          // Never log the request body or amounts; the error message may contain values → name only.
          this.logger.event("error", "engine_command_failed", { requestId: spec.correlationId, commandType: spec.commandType, attempt, error: error instanceof Error ? error.name : "unknown", sqlstate: label });
          if (isTransientDbError(error)) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "TEMPORARY_FAILURE", "TEMPORARY_FAILURE");
          throw error;
        }
      }
    } finally {
      this.gate.release();
    }
  }

  /** Returns the committed outcome of an earlier command with the same key (or a conflict). */
  private async replay<R>(spec: CommandSpec, hash: string, started: number): Promise<CommandResult<R>> {
    const row = await this.prisma.client.auctionCommand.findUnique({
      where: { actorUserId_auctionId_idempotencyKey: { actorUserId: spec.actorUserId, auctionId: spec.auctionId, idempotencyKey: spec.idempotencyKey } },
      select: { id: true, payloadHash: true, status: true, rejectionCode: true, httpStatus: true, response: true },
    });
    if (!row) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "TEMPORARY_FAILURE", "TEMPORARY_FAILURE");
    if (row.payloadHash !== hash) {
      this.metrics.idempotencyConflicts++;
      throw new ApiException(HttpStatus.CONFLICT, "IDEMPOTENCY_CONFLICT", "IDEMPOTENCY_CONFLICT", [{ field: "idempotencyKey", issue: "IDEMPOTENCY_CONFLICT" }]);
    }
    if (row.status === "PENDING") throw new ApiException(HttpStatus.CONFLICT, "DUPLICATE_COMMAND", "DUPLICATE_COMMAND");
    this.metrics.replays++;
    this.metrics.commandLatencyMs.add(performance.now() - started);
    return { commandId: row.id, status: row.status, code: (row.rejectionCode as BiddingErrorCode | null) ?? null, httpStatus: row.httpStatus ?? 200, response: row.response as R, replayed: true };
  }
}
