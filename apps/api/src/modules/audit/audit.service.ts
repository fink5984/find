import { Global, Injectable, Module } from "@nestjs/common";
import { type AuditEventDto, type PageDto } from "@find/contracts";
import { type Prisma } from "@find/db";
import { redact } from "../../common/logger.js";
import { skipTake, toPage } from "../../common/pagination.js";
import { PrismaService } from "../../database/prisma.service.js";

export interface AuditInput {
  actorUserId: string | null;
  houseId?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  requestId?: string | null;
  metadata?: Record<string, unknown>;
}

type Tx = Prisma.TransactionClient;

/**
 * Append-only audit trail for sensitive actions. Metadata is passed through the same redaction
 * as logs and must never contain passwords, tokens or full personal records.
 */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(input: AuditInput, tx?: Tx): Promise<void> {
    const db = tx ?? this.prisma.client;
    await db.auditEvent.create({
      data: {
        actorUserId: input.actorUserId,
        houseId: input.houseId ?? null,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId ?? null,
        requestId: input.requestId ?? null,
        metadata: input.metadata ? (JSON.parse(JSON.stringify(redact(input.metadata), bigintReplacer)) as Prisma.InputJsonValue) : undefined,
      },
    });
  }

  async list(
    filter: { houseId?: string; action?: string; actionPrefixes?: string[]; actorUserId?: string; involvingUserId?: string; targetType?: string; targetId?: string; from?: Date; to?: Date },
    page: number,
    pageSize: number,
  ): Promise<PageDto<AuditEventDto>> {
    const where: Prisma.AuditEventWhereInput = {
      ...(filter.houseId ? { houseId: filter.houseId } : {}),
      ...(filter.action ? { action: { startsWith: filter.action } } : {}),
      AND: [
        ...(filter.actionPrefixes?.length ? [{ OR: filter.actionPrefixes.map((p) => ({ action: { startsWith: p } })) }] : []),
        // Events performed by the user or targeting the user's account.
        ...(filter.involvingUserId ? [{ OR: [{ actorUserId: filter.involvingUserId }, { targetType: "user", targetId: filter.involvingUserId }] }] : []),
      ],
      ...(filter.actorUserId ? { actorUserId: filter.actorUserId } : {}),
      ...(filter.targetType ? { targetType: filter.targetType } : {}),
      ...(filter.targetId ? { targetId: filter.targetId } : {}),
      ...(filter.from || filter.to ? { occurredAt: { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lt: filter.to } : {}) } } : {}),
    };
    const [total, rows] = await this.prisma.client.$transaction([
      this.prisma.client.auditEvent.count({ where }),
      this.prisma.client.auditEvent.findMany({ where, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], ...skipTake(page, pageSize) }),
    ]);
    return toPage(await this.toDtos(rows), total, page, pageSize);
  }

  async recent(houseId: string, take: number): Promise<AuditEventDto[]> {
    const rows = await this.prisma.client.auditEvent.findMany({ where: { houseId }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take });
    return this.toDtos(rows);
  }

  private async toDtos(rows: { id: string; occurredAt: Date; action: string; targetType: string; targetId: string | null; actorUserId: string | null; houseId: string | null; metadata: Prisma.JsonValue }[]): Promise<AuditEventDto[]> {
    const userIds = [...new Set(rows.map((r) => r.actorUserId).filter((x): x is string => Boolean(x)))];
    const houseIds = [...new Set(rows.map((r) => r.houseId).filter((x): x is string => Boolean(x)))];
    const [users, houses] = await Promise.all([
      userIds.length ? this.prisma.client.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true } }) : [],
      houseIds.length ? this.prisma.client.auctionHouse.findMany({ where: { id: { in: houseIds } }, select: { id: true, slug: true, name: true } }) : [],
    ]);
    const userById = new Map(users.map((u) => [u.id, u]));
    const houseById = new Map(houses.map((h) => [h.id, h]));
    return rows.map((r) => {
      const u = r.actorUserId ? userById.get(r.actorUserId) : undefined;
      const h = r.houseId ? houseById.get(r.houseId) : undefined;
      return {
        id: r.id,
        occurredAt: r.occurredAt.toISOString(),
        action: r.action,
        targetType: r.targetType,
        targetId: r.targetId,
        actor: u ? { name: u.name, email: u.email } : null,
        house: h ? { slug: h.slug, name: h.name } : null,
        metadata: (r.metadata as Record<string, unknown> | null) ?? null,
      };
    });
  }
}

function bigintReplacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

@Global()
@Module({ providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
