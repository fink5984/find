/**
 * Auction bidding rules: versioning, increment schedules and engine initialisation.
 * A rules version is immutable; a change creates version n+1 under the auction_execution lock,
 * so no bid command can run against a half-applied change. Prohibited changes after bidding
 * started are refused (docs/BIDDING_RULES.md#versioning).
 */
import { HttpStatus, Injectable } from "@nestjs/common";
import type { BiddingRulesDto, BiddingRulesInput, IncrementBandDto, IncrementScheduleDto, PublicBiddingRulesDto } from "@find/contracts";
import { ApiException, invalid, notFound } from "../../../common/errors.js";
import { PrismaService } from "../../../database/prisma.service.js";
import { AuditService } from "../../audit/audit.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import type { Actor, HouseContext } from "../../identity/guards.js";
import { DEFAULT_SCHEDULE, type IncrementBand, IncrementSchedule, InvalidScheduleError } from "../domain/increments.js";
import { MAX_MINOR } from "../domain/money.js";
import { reject } from "../domain/rejection.js";
import { type BiddingRules, prohibitedChanges, type RulesPolicy } from "../domain/rules.js";
import { type ExecutionRow, insertEvents, lockAuction, lockExecution, type Tx } from "../infrastructure/engine.repository.js";
import { uuidv7 } from "../infrastructure/ids.js";

type RuleRow = Awaited<ReturnType<PrismaService["client"]["auctionRuleVersion"]["findUniqueOrThrow"]>> & { schedule: { bands: { fromMinor: bigint; toMinor: bigint | null; incrementMinor: bigint }[] } };

const money = (v: bigint, currency: string) => ({ amountMinor: v.toString(), currency });

function parseMinorField(value: string | null | undefined, field: string, allowZero = false): bigint | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!/^[0-9]{1,16}$/.test(value)) throw invalid(field, "INVALID_AMOUNT");
  const v = BigInt(value);
  if ((!allowZero && v === 0n) || v > MAX_MINOR) throw invalid(field, "INVALID_AMOUNT");
  return v;
}

/** Validates bands, mapping schedule problems to a 400 with the precise issue. */
export function validatedSchedule(bands: IncrementBand[]): IncrementSchedule {
  try {
    return new IncrementSchedule(bands);
  } catch (error) {
    if (error instanceof InvalidScheduleError) throw invalid("increments", error.issue);
    throw error;
  }
}

export function bandsFromDto(bands: IncrementBandDto[]): IncrementBand[] {
  return bands.map((b, i) => ({
    fromMinor: parseMinorField(b.fromMinor, `increments.${i}.fromMinor`, true)!,
    toMinor: b.toMinor === null ? null : parseMinorField(b.toMinor, `increments.${i}.toMinor`)!,
    incrementMinor: parseMinorField(b.incrementMinor, `increments.${i}.incrementMinor`)!,
  }));
}

@Injectable()
export class RulesService {
  /** Rule versions are immutable, so they can be cached forever by id. */
  private readonly cache = new Map<string, BiddingRules>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  async load(db: Tx | PrismaService["client"], ruleVersionId: string): Promise<BiddingRules> {
    const hit = this.cache.get(ruleVersionId);
    if (hit) return hit;
    const row = (await db.auctionRuleVersion.findUniqueOrThrow({ where: { id: ruleVersionId }, include: { schedule: { include: { bands: { orderBy: { position: "asc" } } } } } })) as RuleRow;
    const rules = this.fromRow(row);
    if (this.cache.size > 5000) this.cache.clear();
    this.cache.set(ruleVersionId, rules);
    return rules;
  }

  private fromRow(r: RuleRow): BiddingRules {
    return {
      id: r.id,
      version: r.version,
      currency: r.currency,
      schedule: new IncrementSchedule(r.schedule.bands.map((b) => ({ fromMinor: b.fromMinor, toMinor: b.toMinor, incrementMinor: b.incrementMinor }))),
      minimumBidMinor: r.minimumBidMinor,
      maxBidMinor: r.maxBidMinor,
      directBidsEnabled: r.directBidsEnabled,
      proxyBidsEnabled: r.proxyBidsEnabled,
      absenteeBidsEnabled: r.absenteeBidsEnabled,
      jumpBidsAllowed: r.jumpBidsAllowed,
      offIncrementPolicy: r.offIncrementPolicy as BiddingRules["offIncrementPolicy"],
      advanceResolution: r.advanceResolution as BiddingRules["advanceResolution"],
      preBidCutoffAt: r.preBidCutoffAt,
      proxyReductionPolicy: r.proxyReductionPolicy as BiddingRules["proxyReductionPolicy"],
      proxyCancellationPolicy: r.proxyCancellationPolicy as BiddingRules["proxyCancellationPolicy"],
      reserveVisibility: r.reserveVisibility as BiddingRules["reserveVisibility"],
      approvalRequired: r.approvalRequired,
      aggregateLimitPolicy: r.aggregateLimitPolicy as BiddingRules["aggregateLimitPolicy"],
      defaultPerLotLimitMinor: r.defaultPerLotLimitMinor,
      reopenPolicy: r.reopenPolicy as BiddingRules["reopenPolicy"],
      auctioneerOverridePolicy: r.auctioneerOverridePolicy as BiddingRules["auctioneerOverridePolicy"],
    };
  }

  publicDto(rules: BiddingRules): PublicBiddingRulesDto {
    return {
      version: rules.version,
      currency: rules.currency,
      increments: rules.schedule.toJSON(),
      directBids: rules.directBidsEnabled,
      maxBids: rules.proxyBidsEnabled,
      absenteeBids: rules.absenteeBidsEnabled,
      jumpBidsAllowed: rules.jumpBidsAllowed,
      offIncrementPolicy: rules.offIncrementPolicy,
      advanceResolution: rules.advanceResolution,
      preBidCutoffAt: rules.preBidCutoffAt?.toISOString() ?? null,
      approvalRequired: rules.approvalRequired,
      reserveVisibility: rules.reserveVisibility,
      tiePolicy: "EARLIEST_SEQUENCE",
    };
  }

  async staffDto(ruleVersionId: string): Promise<BiddingRulesDto> {
    const rules = await this.load(this.prisma.client, ruleVersionId);
    const row = await this.prisma.client.auctionRuleVersion.findUniqueOrThrow({ where: { id: ruleVersionId }, select: { incrementScheduleId: true, reason: true, createdAt: true, createdById: true } });
    const by = row.createdById ? await this.prisma.client.user.findUnique({ where: { id: row.createdById }, select: { name: true } }) : null;
    const c = rules.currency;
    return {
      ...this.publicDto(rules),
      incrementScheduleId: row.incrementScheduleId,
      minimumBid: money(rules.minimumBidMinor, c),
      maxBid: rules.maxBidMinor === null ? null : money(rules.maxBidMinor, c),
      proxyReductionPolicy: rules.proxyReductionPolicy,
      proxyCancellationPolicy: rules.proxyCancellationPolicy,
      aggregateLimitPolicy: rules.aggregateLimitPolicy,
      defaultPerLotLimit: rules.defaultPerLotLimitMinor === null ? null : money(rules.defaultPerLotLimitMinor, c),
      reopenPolicy: rules.reopenPolicy,
      auctioneerOverridePolicy: rules.auctioneerOverridePolicy,
      reason: row.reason,
      createdAt: row.createdAt.toISOString(),
      createdBy: by ? { name: by.name } : null,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Schedules                                                           */
  /* ------------------------------------------------------------------ */

  async createSchedule(db: Tx, houseId: string, name: string, bands: IncrementBand[], actorUserId: string | null): Promise<string> {
    try {
      IncrementSchedule.validate(bands);
    } catch (error) {
      if (error instanceof InvalidScheduleError) throw invalid("increments", error.issue);
      throw error;
    }
    const id = uuidv7();
    await db.bidIncrementSchedule.create({ data: { id, houseId, name: name.slice(0, 120), createdById: actorUserId } });
    await db.bidIncrementBand.createMany({ data: bands.map((b, position) => ({ id: uuidv7(), scheduleId: id, houseId, position, fromMinor: b.fromMinor, toMinor: b.toMinor, incrementMinor: b.incrementMinor })) });
    return id;
  }

  async listSchedules(house: HouseContext): Promise<IncrementScheduleDto[]> {
    const rows = await this.prisma.client.bidIncrementSchedule.findMany({ where: { houseId: house.id }, orderBy: { createdAt: "desc" }, take: 100, include: { bands: { orderBy: { position: "asc" } } } });
    return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.createdAt.toISOString(), bands: r.bands.map((b) => ({ fromMinor: b.fromMinor.toString(), toMinor: b.toMinor?.toString() ?? null, incrementMinor: b.incrementMinor.toString() })) }));
  }

  async createHouseSchedule(house: HouseContext, actor: Actor, name: string, bands: IncrementBandDto[], requestId: string | null): Promise<IncrementScheduleDto> {
    const id = await this.prisma.client.$transaction(async (tx) => {
      const sid = await this.createSchedule(tx, house.id, name, bandsFromDto(bands), actor.userId);
      await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "bidding.schedule_created", targetType: "bid_increment_schedule", targetId: sid, requestId, metadata: { bands: bands.length } }, tx);
      return sid;
    });
    return (await this.listSchedules(house)).find((s) => s.id === id)!;
  }

  /* ------------------------------------------------------------------ */
  /* Initialisation and versioning                                       */
  /* ------------------------------------------------------------------ */

  /**
   * Creates the execution row and rules version 1 when the engine first touches an auction.
   * Sources, most specific first (Phase 04.5 inheritance: platform → house → auction):
   *  - increments: the auction's own increment table if it has one, else the house default
   *    schedule (bidding.defaultScheduleId, referenced as-is — schedules are immutable), else the
   *    platform default schedule;
   *  - approval requirement: the auction's registrationRequired (itself initialised from the house
   *    default when the auction was created);
   *  - every other policy: the house bidding/bidder defaults, which inherit platform values.
   * Only version 1 reads defaults: later changes to house or platform defaults never alter an
   * existing rules version. Idempotent under concurrency (INSERT … ON CONFLICT on the execution row).
   */
  async ensureInitialized(tx: Tx, auctionId: string): Promise<void> {
    const exists = await tx.$queryRaw<{ n: number }[]>`SELECT 1 AS n FROM auction_execution WHERE auction_id = ${auctionId}::uuid`;
    if (exists.length) return;
    const a = await tx.auction.findUniqueOrThrow({ where: { id: auctionId }, select: { id: true, houseId: true, currency: true, biddingRules: true, registrationRequired: true, isExternalHistorical: true } });
    if (a.isExternalHistorical) reject("HISTORICAL_AUCTION_NOT_BIDDABLE");
    const d = await this.settings.houseEffective(a.houseId, tx);
    const v = <T>(k: string) => d.get(k)!.value as T;
    const table = Array.isArray(a.biddingRules) ? (a.biddingRules as { fromMinor: string; incrementMinor: string }[]) : [];
    let scheduleId: string | null = null;
    let source = "auction increment table";
    if (table.length) {
      let schedule: IncrementSchedule;
      try {
        schedule = IncrementSchedule.fromStartPoints(table.map((r) => ({ fromMinor: BigInt(r.fromMinor), incrementMinor: BigInt(r.incrementMinor) })));
      } catch {
        schedule = DEFAULT_SCHEDULE; // an invalid legacy table falls back to the platform default
        source = "platform default increments";
      }
      scheduleId = await this.createSchedule(tx, a.houseId, `Auction ${auctionId.slice(0, 8)} increments`, [...schedule.bands], null);
    } else {
      const houseSchedule = v<string | null>("bidding.defaultScheduleId");
      if (houseSchedule && (await tx.bidIncrementSchedule.findFirst({ where: { id: houseSchedule, houseId: a.houseId }, select: { id: true } }))) {
        scheduleId = houseSchedule;
        source = "house default schedule";
      } else {
        scheduleId = await this.createSchedule(tx, a.houseId, `Auction ${auctionId.slice(0, 8)} increments`, [...DEFAULT_SCHEDULE.bands], null);
        source = "platform default increments";
      }
    }
    const perLot = v<{ amountMinor: string; currency: string } | null>("bidders.defaultPerLotLimit");
    const ruleId = uuidv7();
    await tx.auctionRuleVersion.create({
      data: {
        id: ruleId,
        houseId: a.houseId,
        auctionId,
        version: 1,
        currency: a.currency,
        incrementScheduleId: scheduleId,
        approvalRequired: a.registrationRequired,
        directBidsEnabled: v<boolean>("bidding.directBids"),
        proxyBidsEnabled: v<boolean>("bidding.maxBids"),
        absenteeBidsEnabled: v<boolean>("bidding.absenteeBids"),
        jumpBidsAllowed: v<boolean>("bidding.jumpBidsAllowed"),
        offIncrementPolicy: v<string>("bidding.offIncrementPolicy"),
        advanceResolution: v<string>("bidding.advanceResolution"),
        proxyReductionPolicy: v<string>("bidding.proxyReductionPolicy"),
        proxyCancellationPolicy: v<string>("bidding.proxyCancellationPolicy"),
        reserveVisibility: v<string>("bidding.reserveVisibility"),
        reopenPolicy: v<string>("bidding.reopenPolicy"),
        auctioneerOverridePolicy: v<string>("bidding.auctioneerOverridePolicy"),
        aggregateLimitPolicy: v<string>("bidders.aggregateLimitPolicy"),
        // A money default applies only to auctions in its own currency (no conversion).
        defaultPerLotLimitMinor: perLot && perLot.currency === a.currency ? BigInt(perLot.amountMinor) : null,
        reason: `Initial rules (auction settings + house defaults; increments: ${source})`,
      },
    });
    await tx.$executeRaw`INSERT INTO auction_execution (auction_id, house_id, rule_version_id) VALUES (${auctionId}::uuid, ${a.houseId}::uuid, ${ruleId}::uuid) ON CONFLICT (auction_id) DO NOTHING`;
  }

  /** Whether any bid or instruction was ever accepted in the auction (rules lock in). */
  async biddingStarted(tx: Tx, auctionId: string): Promise<boolean> {
    const r = await tx.$queryRaw<{ started: boolean }[]>`
      SELECT (EXISTS (SELECT 1 FROM bid WHERE auction_id = ${auctionId}::uuid) OR EXISTS (SELECT 1 FROM proxy_instruction WHERE auction_id = ${auctionId}::uuid)) AS started`;
    return r[0]?.started ?? false;
  }

  /** PUT rules: validates, refuses prohibited changes after bidding began, writes version n+1. */
  async putRules(house: HouseContext, actor: Actor, auctionId: string, input: BiddingRulesInput, requestId: string | null): Promise<BiddingRulesDto> {
    const auction = await this.prisma.client.auction.findFirst({ where: { id: auctionId, houseId: house.id }, select: { id: true, currency: true, isExternalHistorical: true } });
    if (!auction) throw notFound("Auction");
    if (auction.isExternalHistorical) throw new ApiException(HttpStatus.CONFLICT, "HISTORICAL_AUCTION_NOT_BIDDABLE", "HISTORICAL_AUCTION_NOT_BIDDABLE");
    const newId = await this.prisma.client.$transaction(async (tx) => {
      await lockAuction(tx, auctionId, "UPDATE");
      await this.ensureInitialized(tx, auctionId);
      const exec = (await lockExecution(tx, auctionId, "UPDATE"))!;
      if (exec.runState === "CLOSED" || exec.runState === "CANCELLED") throw new ApiException(HttpStatus.CONFLICT, "RULES_LOCKED", "RULES_LOCKED");
      const previous = await this.load(tx, exec.ruleVersionId);
      const prevRow = await tx.auctionRuleVersion.findUniqueOrThrow({ where: { id: exec.ruleVersionId }, select: { incrementScheduleId: true } });
      const started = await this.biddingStarted(tx, auctionId);

      let scheduleId = prevRow.incrementScheduleId;
      let schedule = previous.schedule;
      if (input.incrementScheduleId) {
        const s = await tx.bidIncrementSchedule.findFirst({ where: { id: input.incrementScheduleId, houseId: house.id }, include: { bands: { orderBy: { position: "asc" } } } });
        if (!s) throw invalid("incrementScheduleId", "UNKNOWN_SCHEDULE");
        scheduleId = s.id;
        schedule = new IncrementSchedule(s.bands.map((b) => ({ fromMinor: b.fromMinor, toMinor: b.toMinor, incrementMinor: b.incrementMinor })));
      } else if (input.increments) {
        const bands = bandsFromDto(input.increments);
        const candidate = validatedSchedule(bands);
        if (JSON.stringify(candidate.toJSON()) !== JSON.stringify(previous.schedule.toJSON())) {
          scheduleId = await this.createSchedule(tx, house.id, `Auction ${auctionId.slice(0, 8)} increments v${previous.version + 1}`, bands, actor.userId);
          schedule = candidate;
        }
      }
      const cutoff = input.preBidCutoffAt === undefined ? previous.preBidCutoffAt : input.preBidCutoffAt === null ? null : new Date(input.preBidCutoffAt);
      if (cutoff && Number.isNaN(cutoff.getTime())) throw invalid("preBidCutoffAt", "INVALID_DATE");
      const pick = <K extends keyof BiddingRules>(k: K, v: BiddingRules[K] | undefined): BiddingRules[K] => (v === undefined ? previous[k] : v);
      const next: RulesPolicy = {
        currency: previous.currency,
        scheduleId,
        schedule,
        minimumBidMinor: pick("minimumBidMinor", parseMinorField(input.minimumBidMinor, "minimumBidMinor", true) ?? undefined),
        maxBidMinor: input.maxBidMinor === undefined ? previous.maxBidMinor : parseMinorField(input.maxBidMinor, "maxBidMinor")!,
        directBidsEnabled: pick("directBidsEnabled", input.directBids),
        proxyBidsEnabled: pick("proxyBidsEnabled", input.maxBids),
        absenteeBidsEnabled: pick("absenteeBidsEnabled", input.absenteeBids),
        jumpBidsAllowed: pick("jumpBidsAllowed", input.jumpBidsAllowed),
        offIncrementPolicy: pick("offIncrementPolicy", input.offIncrementPolicy),
        advanceResolution: pick("advanceResolution", input.advanceResolution),
        preBidCutoffAt: cutoff,
        proxyReductionPolicy: pick("proxyReductionPolicy", input.proxyReductionPolicy),
        proxyCancellationPolicy: pick("proxyCancellationPolicy", input.proxyCancellationPolicy),
        reserveVisibility: pick("reserveVisibility", input.reserveVisibility),
        approvalRequired: pick("approvalRequired", input.approvalRequired),
        aggregateLimitPolicy: pick("aggregateLimitPolicy", input.aggregateLimitPolicy),
        defaultPerLotLimitMinor: input.defaultPerLotLimitMinor === undefined ? previous.defaultPerLotLimitMinor : parseMinorField(input.defaultPerLotLimitMinor, "defaultPerLotLimitMinor")!,
        reopenPolicy: pick("reopenPolicy", input.reopenPolicy),
        auctioneerOverridePolicy: pick("auctioneerOverridePolicy", input.auctioneerOverridePolicy),
      };
      // Phase 04.5 platform restrictions: a disallowed policy cannot be newly introduced (an existing
      // version that already uses it is left untouched — no retroactive change).
      const platform = await this.settings.platformEffective(tx);
      if (next.offIncrementPolicy === "ACCEPT" && previous.offIncrementPolicy !== "ACCEPT" && platform.get("bidding.offIncrementAcceptAllowed")!.value === false) throw invalid("offIncrementPolicy", "NOT_ALLOWED_BY_PLATFORM");
      if (next.auctioneerOverridePolicy !== "NONE" && previous.auctioneerOverridePolicy === "NONE" && platform.get("bidding.reserveOverrideAllowed")!.value === false) throw invalid("auctioneerOverridePolicy", "NOT_ALLOWED_BY_PLATFORM");
      const { id: _i, version: _v, ...prevPolicy } = previous;
      const blocked = prohibitedChanges({ ...prevPolicy, scheduleId: prevRow.incrementScheduleId }, next, started);
      if (blocked.length) throw new ApiException(HttpStatus.CONFLICT, "RULES_LOCKED", "RULES_LOCKED", blocked.map((f) => ({ field: f, issue: "LOCKED_AFTER_BIDDING_STARTED" })));
      const reason = input.reason?.trim() || null;
      if (started && (!reason || reason.length < 5)) throw invalid("reason", "REASON_REQUIRED_AFTER_BIDDING_STARTED");

      const id = uuidv7();
      await tx.auctionRuleVersion.create({
        data: {
          id,
          houseId: house.id,
          auctionId,
          version: previous.version + 1,
          currency: next.currency,
          incrementScheduleId: next.scheduleId,
          minimumBidMinor: next.minimumBidMinor,
          maxBidMinor: next.maxBidMinor,
          directBidsEnabled: next.directBidsEnabled,
          proxyBidsEnabled: next.proxyBidsEnabled,
          absenteeBidsEnabled: next.absenteeBidsEnabled,
          jumpBidsAllowed: next.jumpBidsAllowed,
          offIncrementPolicy: next.offIncrementPolicy,
          advanceResolution: next.advanceResolution,
          preBidCutoffAt: next.preBidCutoffAt,
          proxyReductionPolicy: next.proxyReductionPolicy,
          proxyCancellationPolicy: next.proxyCancellationPolicy,
          reserveVisibility: next.reserveVisibility,
          approvalRequired: next.approvalRequired,
          aggregateLimitPolicy: next.aggregateLimitPolicy,
          defaultPerLotLimitMinor: next.defaultPerLotLimitMinor,
          reopenPolicy: next.reopenPolicy,
          auctioneerOverridePolicy: next.auctioneerOverridePolicy,
          reason,
          createdById: actor.userId,
        },
      });
      await this.appendAuctionEvent(tx, exec, { type: "BiddingRulesVersioned", visibility: "PUBLIC", publicPayload: { version: previous.version + 1 }, privatePayload: { reason, previousVersion: previous.version } }, { actorUserId: actor.userId, correlationId: requestId, commandId: null }, { ruleVersionId: id, biddingStarted: started });
      await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "bidding.rules_versioned", targetType: "auction", targetId: auctionId, requestId, metadata: { version: previous.version + 1, biddingStarted: started } }, tx);
      return id;
    });
    return this.staffDto(newId);
  }

  /**
   * Appends one auction-level event (lot_id NULL) under the auction_execution FOR UPDATE lock and
   * advances the execution row's sequences/version (and optionally its rules version).
   */
  async appendAuctionEvent(
    tx: Tx,
    exec: ExecutionRow,
    e: { type: string; visibility: "PUBLIC" | "PRIVATE"; publicPayload: Record<string, unknown> | null; privatePayload: Record<string, unknown> },
    ctx: { actorUserId: string | null; correlationId: string | null; commandId: string | null },
    update: { ruleVersionId?: string; biddingStarted?: boolean } = {},
  ): Promise<string> {
    exec.sequence += 1n;
    exec.stateVersion += 1n;
    const publicSequence = e.visibility === "PUBLIC" ? (exec.publicSequence += 1n) : null;
    const id = uuidv7();
    await insertEvents(
      tx,
      [{ id, houseId: exec.houseId, auctionId: exec.auctionId, lotId: null, type: e.type, sequence: exec.sequence, publicSequence, stateVersion: exec.stateVersion, visibility: e.visibility, subjectBidderId: null, publicPayload: e.visibility === "PUBLIC" ? e.publicPayload ?? {} : null, privatePayload: e.privatePayload }],
      { actorUserId: ctx.actorUserId, correlationId: ctx.correlationId, commandId: ctx.commandId as string, acceptedAt: exec.now },
    );
    await tx.$executeRaw`
      UPDATE auction_execution SET sequence = ${exec.sequence}, public_sequence = ${exec.publicSequence}, state_version = ${exec.stateVersion},
             rule_version_id = COALESCE(${update.ruleVersionId ?? null}::uuid, rule_version_id),
             bidding_started_at = CASE WHEN ${update.biddingStarted ?? false}::boolean AND bidding_started_at IS NULL THEN now() ELSE bidding_started_at END,
             updated_at = now()
       WHERE auction_id = ${exec.auctionId}::uuid`;
    if (update.ruleVersionId) exec.ruleVersionId = update.ruleVersionId;
    return id;
  }
}
