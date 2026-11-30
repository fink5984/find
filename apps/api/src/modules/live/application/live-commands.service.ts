/**
 * Write side of the live studio. Every financial or execution change is ONE Phase 03 engine
 * command (AuctionEngineService) — the live layer adds, inside the engine's own transaction:
 *   - the session row lock (global lock order step 0) and the operator control lease check,
 *   - queue / current-lot pointer updates and the session event, committed atomically.
 * Nothing here computes a price, a leader or an outcome.
 */
import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import { hasPermission, type BidCommandResultDto, type LiveCommand, type LiveCommandInput, type LiveCommandResultDto, type LiveControlInput, type LiveLeaseDto, type LiveQueueInput, type StaffBidInput } from "@find/contracts";
import { ApiException, conflict, forbidden, invalid, notFound } from "../../../common/errors.js";
import { APP_CONFIG, type AppConfig } from "../../../config/app-config.js";
import { PrismaService } from "../../../database/prisma.service.js";
import type { Actor, HouseContext } from "../../identity/guards.js";
import type { CommandResult } from "../../auction-engine/application/command-processor.js";
import { type EngineHooks, AuctionEngineService } from "../../auction-engine/application/engine.service.js";
import { EngineQueries } from "../../auction-engine/application/queries.service.js";
import { reject } from "../../auction-engine/domain/rejection.js";
import type { Tx } from "../../auction-engine/infrastructure/engine.repository.js";
import { canOpenFromQueue, changeQueue, COMMAND_MAP, CURRENT_LOT_COMMANDS, decideLease, deriveStatus, FINAL_LOT_STATES, holdsLease, type Lease, type LotState, VERSIONED_COMMANDS } from "../domain/live-domain.js";
import { appendLiveEvent, loadQueue, lockSession, readLease, readSession, type SessionRow, setQueueState, writeLease, writeQueue } from "../infrastructure/live.repository.js";
import type { SessionInfo } from "./live-queries.service.js";

const toLease = (r: { holder_user_id: string | null; holder_client_id: string | null; expires_at: Date | null; version: number }): Lease => ({ holderUserId: r.holder_user_id, holderClientId: r.holder_client_id, expiresAt: r.expires_at, version: r.version });

@Injectable()
export class LiveCommandService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: AuctionEngineService,
    private readonly engineQueries: EngineQueries,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private get ttl(): number {
    return this.config.live.leaseTtlSeconds;
  }

  /**
   * Engine `before` hook: locks the session (step 0), verifies the operator lease server-side and
   * renews it implicitly. Rejections are recorded durably by the engine's command processor.
   */
  private guard(sessionId: string, userId: string, clientId: string, opts: { lease: boolean | ((s: SessionRow) => Promise<boolean>); mode: "UPDATE" | "SHARE"; check?: (tx: Tx, s: SessionRow) => Promise<void> }): (tx: Tx) => Promise<void> {
    return async (tx) => {
      const s = await lockSession(tx, sessionId, opts.mode);
      if (!s) reject("LIVE_SESSION_NOT_ACTIVE", "NO_SESSION");
      const needLease = typeof opts.lease === "function" ? await opts.lease(s) : opts.lease;
      if (needLease) {
        const lease = toLease(await readLease(tx, sessionId));
        if (!holdsLease(lease, userId, clientId, s.now)) reject("OPERATOR_CONTROL_REQUIRED", "LEASE_NOT_HELD");
        if (opts.mode === "UPDATE") await writeLease(tx, sessionId, { holderUserId: userId, holderClientId: lease.holderClientId ?? clientId, expiresAt: new Date(s.now.getTime() + this.ttl * 1000), version: lease.version }, true);
      }
      await opts.check?.(tx, s);
    };
  }

  private async lotIdOf(auctionId: string, lotNumber: string): Promise<string> {
    const lot = await this.prisma.client.lot.findFirst({ where: { auctionId, lotNumber }, select: { id: true } });
    if (!lot) throw notFound("Lot");
    return lot.id;
  }

  /* ------------------------------------------------------------------ */
  /* Operator commands                                                   */
  /* ------------------------------------------------------------------ */

  async command(s: SessionInfo, house: HouseContext, actor: Actor, input: LiveCommandInput & { sellBelowReserve?: boolean }, rid: string | null): Promise<{ result: CommandResult<unknown>; body: LiveCommandResultDto }> {
    const map = COMMAND_MAP[input.command];
    if (VERSIONED_COMMANDS.includes(input.command) && input.expectedStateVersion === undefined) throw invalid("expectedStateVersion", "REQUIRED_FOR_COMMAND");
    const override = Boolean(input.sellBelowReserve);
    if (override) {
      if (input.command !== "SELL") throw forbidden("RESERVE_OVERRIDE_ONLY_ON_SELL");
      if (!hasPermission(house.role, "auction.correct")) throw forbidden("RESERVE_OVERRIDE_REQUIRES_ELEVATED_PERMISSION");
      if (!input.reason || input.reason.trim().length < 5) throw invalid("reason", "REASON_REQUIRED");
    }
    const ref = { houseId: s.houseId, auctionId: s.auctionId };
    let lotId: string | null = null;
    if (map.kind === "lot") {
      if (CURRENT_LOT_COMMANDS.includes(input.command)) {
        if (!s.currentLotId) throw conflict("NO_CURRENT_LOT");
        lotId = s.currentLotId;
      } else {
        if (!input.lotNumber) throw invalid("lotNumber", "REQUIRED");
        lotId = await this.lotIdOf(s.auctionId, input.lotNumber.toUpperCase());
      }
    }
    const targetLot = lotId;
    const cmd = input.command;

    const hooks: EngineHooks = {
      before: this.guard(s.id, actor.userId, input.clientId, {
        lease: true,
        mode: "UPDATE",
        check: async (tx, row) => {
          if (cmd === "START" && row.prep_status !== "READY") reject("LIVE_SESSION_NOT_ACTIVE", "SESSION_NOT_READY");
          if (CURRENT_LOT_COMMANDS.includes(cmd) && row.current_lot_id !== targetLot) reject("STALE_STATE", "CURRENT_LOT_CHANGED");
          if (cmd === "OPEN_LOT") {
            const verdict = canOpenFromQueue(await loadQueue(tx, s.id), targetLot!);
            if (verdict !== "OK") reject("INVALID_STATE_TRANSITION", verdict);
          }
        },
      }),
      after: async (tx, info) => this.afterCommand(tx, s, actor.userId, cmd, targetLot, info.lotStatus as LotState | null),
    };

    let result: CommandResult<unknown>;
    if (map.kind === "auction") {
      result = await this.engine.auctionCommand(ref, actor.userId, map.engine, input.idempotencyKey, input.reason ?? null, rid, hooks);
    } else {
      result = await this.engine.lotCommand(
        { ...ref, lotId: targetLot! },
        actor.userId,
        map.engine,
        { key: input.idempotencyKey, reason: input.reason ?? null, expectedStateVersion: input.expectedStateVersion, requireClosingStage: cmd === "SELL" ? 2 : undefined, sellBelowReserve: override, overrideAuthorized: override, confidential: false, hooks },
        rid,
      );
    }
    const fresh = await readSession(this.prisma.client as unknown as Tx, s.id);
    const lotNumber = targetLot ? (await this.prisma.client.lot.findUnique({ where: { id: targetLot }, select: { lotNumber: true } }))?.lotNumber ?? null : null;
    return {
      result,
      body: {
        outcome: result.status,
        code: result.code,
        replayed: result.replayed,
        command: cmd,
        lotNumber,
        lot: targetLot ? await this.engineQueries.lotSnapshot(this.prisma.client, s.auctionId, targetLot) : null,
        status: fresh ? deriveStatus(fresh.prep_status, fresh.run_state) : s.status,
      },
    };
  }

  /** Session pointer, queue state and session event: same transaction as the engine change. */
  private async afterCommand(tx: Tx, s: SessionInfo, actorUserId: string, cmd: LiveCommand, lotId: string | null, lotStatus: LotState | null): Promise<void> {
    const row = { id: s.id, house_id: s.houseId };
    switch (cmd) {
      case "START":
        await tx.$executeRaw`UPDATE live_session SET started_at = COALESCE(started_at, now()), paused_at = NULL WHERE id = ${s.id}::uuid`;
        await appendLiveEvent(tx, row, "SessionStarted", "PUBLIC", actorUserId);
        return;
      case "PAUSE":
        await tx.$executeRaw`UPDATE live_session SET paused_at = now() WHERE id = ${s.id}::uuid`;
        await appendLiveEvent(tx, row, "SessionPaused", "PUBLIC", actorUserId);
        return;
      case "RESUME":
        await tx.$executeRaw`UPDATE live_session SET paused_at = NULL WHERE id = ${s.id}::uuid`;
        await appendLiveEvent(tx, row, "SessionResumed", "PUBLIC", actorUserId);
        return;
      case "END":
        await tx.$executeRaw`UPDATE live_session SET completed_at = now(), paused_at = NULL WHERE id = ${s.id}::uuid`;
        // Lots never offered were closed UNSOLD (notOffered) by the engine; the queue records it.
        await tx.$executeRaw`UPDATE live_queue_entry SET state = 'DONE', updated_at = now() WHERE session_id = ${s.id}::uuid AND state <> 'DONE'`;
        await appendLiveEvent(tx, row, "SessionCompleted", "PUBLIC", actorUserId);
        return;
      case "OPEN_LOT":
      case "REOPEN": {
        await setQueueState(tx, s.id, lotId!, "ACTIVE");
        await tx.$executeRaw`UPDATE live_session SET current_lot_id = ${lotId}::uuid WHERE id = ${s.id}::uuid`;
        const n = await tx.$queryRaw<{ lot_number: string; position: number }[]>`SELECT l.lot_number, q.position FROM lot l LEFT JOIN live_queue_entry q ON q.lot_id = l.id AND q.session_id = ${s.id}::uuid WHERE l.id = ${lotId}::uuid`;
        await appendLiveEvent(tx, row, cmd === "REOPEN" ? "LotReopened" : "CurrentLotChanged", "PUBLIC", actorUserId, { lotNumber: n[0]?.lot_number ?? null, position: n[0]?.position === null || n[0]?.position === undefined ? null : n[0].position + 1 });
        return;
      }
      case "SELL":
      case "PASS":
      case "WITHDRAW":
        if (lotStatus && FINAL_LOT_STATES.includes(lotStatus)) {
          await setQueueState(tx, s.id, lotId!, "DONE");
          const n = await tx.$queryRaw<{ lot_number: string }[]>`SELECT lot_number FROM lot WHERE id = ${lotId}::uuid`;
          await appendLiveEvent(tx, row, "LotCompleted", "PUBLIC", actorUserId, { lotNumber: n[0]?.lot_number ?? null, status: lotStatus });
        }
        return;
      default:
        return; // GOING_ONCE / GOING_TWICE: the engine's own public events describe the change.
    }
  }

  /**
   * Configured automatic next-lot progression (explicit per session, off by default). Opens the
   * next PENDING lot once the current lot has been authoritatively closed for the configured delay.
   * The idempotency key is derived from the closed lot, so several API instances can never open
   * twice; the engine still refuses if another lot is live.
   */
  async autoAdvanceDue(): Promise<number> {
    const due = await this.prisma.client.$queryRaw<{ session_id: string; house_id: string; auction_id: string; current_lot_id: string; actor: string }[]>`
      SELECT s.id AS session_id, s.house_id, s.auction_id, s.current_lot_id, COALESCE(l.holder_user_id, s.created_by_user_id) AS actor
        FROM live_session s
        JOIN auction a ON a.id = s.auction_id AND a.run_state = 'OPEN'
        JOIN lot cl ON cl.id = s.current_lot_id AND cl.status IN ('SOLD', 'UNSOLD', 'WITHDRAWN', 'CANCELLED')
        JOIN lot_bidding_state st ON st.lot_id = cl.id AND st.closed_at IS NOT NULL AND st.closed_at <= now() - make_interval(secs => s.auto_advance_seconds)
        LEFT JOIN live_operator_lease l ON l.session_id = s.id
       WHERE s.auto_advance_seconds IS NOT NULL
       LIMIT 100`;
    let opened = 0;
    for (const d of due) {
      const queue = await loadQueue(this.prisma.client as unknown as Tx, d.session_id);
      const next = queue.find((i) => i.state === "PENDING" && (i.lotStatus === "QUEUED" || i.lotStatus === "PRE_BIDDING"));
      if (!next) continue;
      const pseudo = { id: d.session_id, houseId: d.house_id } as SessionInfo;
      const r = await this.engine.lotCommand({ houseId: d.house_id, auctionId: d.auction_id, lotId: next.lotId }, d.actor, "OPEN", {
        key: `auto-advance:${d.current_lot_id}`,
        reason: "AUTO_ADVANCE",
        hooks: {
          before: async (tx) => {
            const row = await lockSession(tx, d.session_id, "UPDATE");
            if (!row || row.current_lot_id !== d.current_lot_id) reject("STALE_STATE", "CURRENT_LOT_CHANGED");
            if (canOpenFromQueue(await loadQueue(tx, d.session_id), next.lotId) !== "OK") reject("INVALID_STATE_TRANSITION", "NOT_NEXT_IN_QUEUE");
          },
          after: async (tx) => this.afterCommand(tx, pseudo, d.actor, "OPEN_LOT", next.lotId, "OPEN"),
        },
      }, null);
      if (r.status === "ACCEPTED" && !r.replayed) opened += 1;
    }
    return opened;
  }

  /* ------------------------------------------------------------------ */
  /* Floor and telephone bids                                            */
  /* ------------------------------------------------------------------ */

  async staffBid(s: SessionInfo, house: HouseContext, actor: Actor, input: StaffBidInput, source: "FLOOR" | "TELEPHONE", rid: string | null): Promise<CommandResult<BidCommandResultDto>> {
    if (!s.currentLotId) throw conflict("NO_CURRENT_LOT");
    const lotId = s.currentLotId;
    let bidderId: string;
    let paddleId: string | null = null;
    let assignment: { id: string; staffUserId: string } | null = null;
    if (source === "FLOOR") {
      if (!hasPermission(house.role, "live.floor_bid")) throw forbidden();
      if (!input.paddleNumber) throw invalid("paddleNumber", "REQUIRED");
      const paddle = await this.prisma.client.livePaddle.findFirst({ where: { sessionId: s.id, paddleNumber: input.paddleNumber.toUpperCase(), revokedAt: null }, select: { id: true, bidderUserId: true } });
      // Unknown paddles are refused: an operator cannot invent a competitor.
      if (!paddle) throw new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, "BIDDER_NOT_APPROVED", "BIDDER_NOT_APPROVED", [{ field: "paddleNumber", issue: "PADDLE_NOT_REGISTERED" }]);
      bidderId = paddle.bidderUserId;
      paddleId = paddle.id;
    } else {
      if (!hasPermission(house.role, "live.phone_bid")) throw forbidden();
      if (!input.phoneAssignmentId) throw invalid("phoneAssignmentId", "REQUIRED");
      const a = await this.prisma.client.livePhoneAssignment.findFirst({ where: { id: input.phoneAssignmentId, sessionId: s.id, status: { notIn: ["CANCELLED", "DONE"] } }, select: { id: true, bidderUserId: true, staffUserId: true, lotId: true } });
      if (!a) throw notFound("PhoneAssignment");
      if (a.lotId !== lotId) throw conflict("PHONE_ASSIGNMENT_NOT_FOR_CURRENT_LOT");
      bidderId = a.bidderUserId;
      assignment = { id: a.id, staffUserId: a.staffUserId };
    }
    const hooks: EngineHooks = {
      before: this.guard(s.id, actor.userId, input.clientId, {
        // Floor bids are entered by the operator in control; a telephone bid by its assigned
        // representative (or the operator in control).
        lease: source === "FLOOR" ? true : async () => assignment!.staffUserId !== actor.userId,
        mode: source === "FLOOR" ? "UPDATE" : "SHARE",
        check: async (tx, row) => {
          if (row.current_lot_id !== lotId) reject("STALE_STATE", "CURRENT_LOT_CHANGED");
          if (paddleId) {
            const p = await tx.$queryRaw<{ revoked_at: Date | null }[]>`SELECT revoked_at FROM live_paddle WHERE id = ${paddleId}::uuid FOR SHARE`;
            if (!p[0] || p[0].revoked_at) reject("BIDDER_NOT_APPROVED", "PADDLE_REVOKED");
          }
        },
      }),
    };
    return this.engine.placeBidFor({ houseId: s.houseId, auctionId: s.auctionId, lotId }, actor.userId, bidderId, source, { amountMinor: input.amountMinor, currency: input.currency, idempotencyKey: input.idempotencyKey, expectedStateVersion: input.expectedStateVersion }, rid, hooks);
  }

  /* ------------------------------------------------------------------ */
  /* Queue and operator control                                          */
  /* ------------------------------------------------------------------ */

  async queue(s: SessionInfo, actor: Actor, input: LiveQueueInput): Promise<void> {
    await this.prisma.client.$transaction(async (tx) => {
      const row = await lockSession(tx as Tx, s.id, "UPDATE");
      if (!row) throw notFound("LiveSession");
      if (row.run_state === "CLOSED" || row.run_state === "CANCELLED") throw conflict("LIVE_SESSION_ENDED");
      const lease = toLease(await readLease(tx as Tx, s.id));
      if (!holdsLease(lease, actor.userId, input.clientId, row.now)) throw new ApiException(HttpStatus.CONFLICT, "OPERATOR_CONTROL_REQUIRED", "OPERATOR_CONTROL_REQUIRED");
      const items = await loadQueue(tx as Tx, s.id);
      const lot = items.find((i) => i.lotNumber === input.lotNumber.toUpperCase());
      if (!lot) throw notFound("Lot");
      const change = changeQueue(items, input.action, lot.lotId, input.toPosition);
      if (!change.ok) throw conflict(change.code);
      await writeQueue(tx as Tx, s.id, change.items);
      await appendLiveEvent(tx as Tx, { id: s.id, house_id: s.houseId }, "QueueChanged", "PUBLIC", actor.userId, { action: input.action, lotNumber: lot.lotNumber, toPosition: input.toPosition ?? null });
    });
  }

  async control(s: SessionInfo, house: HouseContext, actor: Actor, input: LiveControlInput): Promise<LiveLeaseDto> {
    const canOperate = hasPermission(house.role, "auction.operate");
    const canSupervise = hasPermission(house.role, "live.supervise");
    let target: { userId: string; canOperate: boolean } | undefined;
    if (input.action === "TRANSFER") {
      if (!input.toUserId) throw invalid("toUserId", "REQUIRED");
      const m = await this.prisma.client.houseMembership.findFirst({ where: { houseId: house.id, userId: input.toUserId, status: "ACTIVE" }, select: { role: true } });
      target = { userId: input.toUserId, canOperate: m ? hasPermission(m.role, "auction.operate") : false };
    }
    return this.prisma.client.$transaction(async (tx) => {
      const row = await lockSession(tx as Tx, s.id, "UPDATE");
      if (!row) throw notFound("LiveSession");
      const lease = toLease(await readLease(tx as Tx, s.id));
      const d = decideLease(input.action, lease, { userId: actor.userId, clientId: input.clientId, canOperate, canSupervise }, row.now, this.ttl, target);
      if (!d.ok) {
        if (d.code === "FORBIDDEN") throw forbidden();
        throw new ApiException(HttpStatus.CONFLICT, d.code === "INVALID_TARGET" ? "VALIDATION_FAILED" : "OPERATOR_CONTROL_REQUIRED", d.code, [{ field: "action", issue: d.code }]);
      }
      await writeLease(tx as Tx, s.id, d.next, input.action === "RENEW");
      // Every handover is audited in the append-only session event stream (STAFF only).
      if (d.event) await appendLiveEvent(tx as Tx, { id: s.id, house_id: s.houseId }, d.event, "STAFF", actor.userId, { fromUserId: lease.holderUserId, toUserId: d.next.holderUserId, reason: input.reason ?? null });
      return this.leaseDto(tx as Tx, s.id, actor.userId, input.clientId, row.now);
    });
  }

  async leaseDto(db: Tx, sessionId: string, userId: string, clientId: string | null, now: Date): Promise<LiveLeaseDto> {
    const r = await db.$queryRaw<{ holder_user_id: string | null; holder_client_id: string | null; expires_at: Date | null; version: number; name: string | null }[]>`
      SELECT l.holder_user_id, l.holder_client_id, l.expires_at, l.version, u.name FROM live_operator_lease l LEFT JOIN app_user u ON u.id = l.holder_user_id WHERE l.session_id = ${sessionId}::uuid`;
    const l = r[0];
    if (!l) return { holder: null, heldByYou: false, expiresAt: null, version: 0, ttlSeconds: this.ttl };
    const lease = toLease(l);
    const active = lease.holderUserId !== null && lease.expiresAt !== null && lease.expiresAt.getTime() > now.getTime();
    return {
      holder: active && l.holder_user_id ? { userId: l.holder_user_id, name: l.name ?? "" } : null,
      heldByYou: clientId !== null && holdsLease(lease, userId, clientId, now),
      expiresAt: active ? lease.expiresAt!.toISOString() : null,
      version: lease.version,
      ttlSeconds: this.ttl,
    };
  }
}
