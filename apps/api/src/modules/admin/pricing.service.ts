/**
 * Platform commission configuration (Phase 04.5) — the commercial layer Phase 06 settlement will
 * read. A commission agreement is what FIND charges the AUCTION HOUSE; it is distinct from the
 * buyer's premium, which the house charges the buyer (auction.buyer_premium_bps).
 *
 * Agreements are append-only versions per scope (platform default = no house). The agreement in
 * force at time T is the latest version of the house with effective_from <= T, else the latest
 * platform default with effective_from <= T, else NONE — no rate is ever assumed. Nothing here
 * creates invoices or collects payments. Integration boundary: `effectiveAt(houseId, at)`.
 */
import { Injectable } from "@nestjs/common";
import { COMMISSION_BASES, SUPPORTED_CURRENCIES, type CommissionAgreementDto, type CommissionAgreementInput, type CommissionBasis, type EffectiveCommissionDto } from "@find/contracts";
import { type Prisma } from "@find/db";
import { invalid } from "../../common/errors.js";
import { PrismaService } from "../../database/prisma.service.js";
import { uuidv7 } from "../auction-engine/infrastructure/ids.js";
import { AuditService } from "../audit/audit.service.js";

type Row = Prisma.CommissionAgreementGetPayload<{ include: { house: { select: { slug: true; name: true } } } }>;

const MINOR = /^[0-9]{1,16}$/;

@Injectable()
export class PricingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async names(ids: (string | null)[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((x): x is string => Boolean(x)))];
    const users = unique.length ? await this.prisma.client.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } }) : [];
    return new Map(users.map((u) => [u.id, u.name]));
  }

  private toDto(r: Row, currentId: string | null, names: Map<string, string>): CommissionAgreementDto {
    return {
      id: r.id,
      house: r.house ? { slug: r.house.slug, name: r.house.name } : null,
      version: r.version,
      rateBps: r.rateBps,
      basis: r.basis as CommissionBasis,
      currency: r.currency,
      minimumFee: r.minimumFeeMinor !== null && r.currency ? { amountMinor: r.minimumFeeMinor.toString(), currency: r.currency } : null,
      fixedFee: r.fixedFeeMinor !== null && r.currency ? { amountMinor: r.fixedFeeMinor.toString(), currency: r.currency } : null,
      effectiveFrom: r.effectiveFrom.toISOString(),
      reason: r.reason,
      createdBy: r.createdById && names.has(r.createdById) ? { name: names.get(r.createdById)! } : null,
      createdAt: r.createdAt.toISOString(),
      current: r.id === currentId,
    };
  }

  private async latestEffective(houseId: string | null, at: Date): Promise<Row | null> {
    return this.prisma.client.commissionAgreement.findFirst({ where: { houseId, effectiveFrom: { lte: at } }, orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }], include: { house: { select: { slug: true, name: true } } } });
  }

  /** Version history of one scope (null = platform default), newest first. */
  async history(houseId: string | null): Promise<CommissionAgreementDto[]> {
    const rows = await this.prisma.client.commissionAgreement.findMany({ where: { houseId }, orderBy: { version: "desc" }, include: { house: { select: { slug: true, name: true } } } });
    const current = await this.latestEffective(houseId, new Date());
    const names = await this.names(rows.map((r) => r.createdById));
    return rows.map((r) => this.toDto(r, current?.id ?? null, names));
  }

  /** Phase 06 integration boundary: the agreement in force for a house at a moment. */
  async effectiveAt(houseId: string, at: Date): Promise<EffectiveCommissionDto> {
    const own = await this.latestEffective(houseId, at);
    const row = own ?? (await this.latestEffective(null, at));
    if (!row) return { source: "NONE", agreement: null };
    const names = await this.names([row.createdById]);
    return { source: own ? "HOUSE" : "PLATFORM", agreement: this.toDto(row, row.id, names) };
  }

  /** Houses with their own agreement in force (overview for the pricing page). */
  async houseAgreements(): Promise<CommissionAgreementDto[]> {
    const houses = await this.prisma.client.commissionAgreement.findMany({ where: { houseId: { not: null } }, distinct: ["houseId"], select: { houseId: true } });
    const out: CommissionAgreementDto[] = [];
    for (const h of houses) {
      const row = await this.latestEffective(h.houseId, new Date());
      if (row) out.push(this.toDto(row, row.id, await this.names([row.createdById])));
    }
    return out.sort((a, b) => (a.house?.name ?? "").localeCompare(b.house?.name ?? ""));
  }

  async create(actorUserId: string, houseId: string | null, input: CommissionAgreementInput, requestId: string | null): Promise<CommissionAgreementDto> {
    if (!Number.isInteger(input.rateBps) || input.rateBps < 0 || input.rateBps > 10000) throw invalid("rateBps", "OUT_OF_RANGE");
    if (!(COMMISSION_BASES as readonly string[]).includes(input.basis)) throw invalid("basis", "INVALID_OPTION");
    const fees = { minimumFeeMinor: input.minimumFeeMinor ?? null, fixedFeeMinor: input.fixedFeeMinor ?? null };
    for (const [k, v] of Object.entries(fees)) if (v !== null && !MINOR.test(v)) throw invalid(k, "INVALID_AMOUNT");
    const currency = input.currency ?? null;
    if (currency !== null && !(SUPPORTED_CURRENCIES as readonly string[]).includes(currency)) throw invalid("currency", "INVALID_CURRENCY");
    if ((fees.minimumFeeMinor !== null || fees.fixedFeeMinor !== null) && !currency) throw invalid("currency", "REQUIRED_WITH_FEES");
    const effectiveFrom = new Date(input.effectiveFrom);
    if (Number.isNaN(effectiveFrom.getTime())) throw invalid("effectiveFrom", "INVALID_DATE");
    // Agreements govern future sales: back-dating would change terms of sales already concluded.
    if (effectiveFrom.getTime() < Date.now() - 60_000) throw invalid("effectiveFrom", "MUST_NOT_BE_IN_THE_PAST");
    if (!input.reason || input.reason.trim().length < 5) throw invalid("reason", "REASON_REQUIRED");

    const id = await this.prisma.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`commission:${houseId ?? "platform"}`}))`;
      const last = await tx.commissionAgreement.findFirst({ where: { houseId }, orderBy: { version: "desc" }, select: { version: true } });
      const rowId = uuidv7();
      await tx.commissionAgreement.create({
        data: {
          id: rowId,
          houseId,
          version: (last?.version ?? 0) + 1,
          rateBps: input.rateBps,
          basis: input.basis,
          currency,
          minimumFeeMinor: fees.minimumFeeMinor === null ? null : BigInt(fees.minimumFeeMinor),
          fixedFeeMinor: fees.fixedFeeMinor === null ? null : BigInt(fees.fixedFeeMinor),
          effectiveFrom,
          reason: input.reason.trim().slice(0, 500),
          createdById: actorUserId,
        },
      });
      await this.audit.record({ actorUserId, houseId, action: "pricing.commission_versioned", targetType: "commission_agreement", targetId: rowId, requestId, metadata: { version: (last?.version ?? 0) + 1, rateBps: input.rateBps, basis: input.basis, currency, ...fees, effectiveFrom: effectiveFrom.toISOString(), reason: input.reason.trim().slice(0, 500) } }, tx);
      return rowId;
    });
    return (await this.history(houseId)).find((a) => a.id === id)!;
  }
}
