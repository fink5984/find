/**
 * Platform user administration (Phase 04.5).
 *
 * Security-sensitive actions (suspend, reactivate, revoke sessions, platform role) require the
 * `platform.users.security` permission, re-authentication with the acting administrator's current
 * password and a written reason, and are audited. An administrator can never act on their own
 * account here (no self-grant, no self-revocation, no self-suspension), and the last active
 * SUPER_ADMIN can never be removed. There is no impersonation.
 */
import { Injectable } from "@nestjs/common";
import type { AdminUserDetailDto, AdminUserStatus, AdminUserSummaryDto, PageDto } from "@find/contracts";
import { type Prisma } from "@find/db";
import { conflict, forbidden, invalid, notFound } from "../../common/errors.js";
import { skipTake, toPage } from "../../common/pagination.js";
import { PrismaService } from "../../database/prisma.service.js";
import { lockBidderExclusive } from "../auction-engine/infrastructure/engine.repository.js";
import { AuditService } from "../audit/audit.service.js";
import { AuthService } from "../identity/auth.service.js";
import type { Actor } from "../identity/guards.js";

const summarySelect = {
  id: true,
  name: true,
  email: true,
  emailVerified: true,
  status: true,
  platformRole: true,
  createdAt: true,
  _count: { select: { memberships: { where: { status: { not: "REMOVED" } } } } },
} as const satisfies Prisma.UserSelect;

type SummaryRow = Prisma.UserGetPayload<{ select: typeof summarySelect }>;

@Injectable()
export class AdminUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
  ) {}

  private summary(u: SummaryRow): AdminUserSummaryDto {
    return { id: u.id, name: u.name, email: u.email, emailVerified: u.emailVerified, status: u.status as AdminUserStatus, platformRole: u.platformRole, membershipCount: u._count.memberships, createdAt: u.createdAt.toISOString() };
  }

  async list(q: { q?: string; status?: AdminUserStatus; role?: "USER" | "SUPER_ADMIN"; verified?: boolean; page: number; pageSize: number }): Promise<PageDto<AdminUserSummaryDto>> {
    const where: Prisma.UserWhereInput = {
      ...(q.q ? { OR: [{ email: { contains: q.q.toLowerCase(), mode: "insensitive" } }, { name: { contains: q.q, mode: "insensitive" } }] } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.role ? { platformRole: q.role } : {}),
      ...(q.verified !== undefined ? { emailVerified: q.verified } : {}),
    };
    const [total, rows] = await this.prisma.client.$transaction([
      this.prisma.client.user.count({ where }),
      this.prisma.client.user.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "asc" }], ...skipTake(q.page, q.pageSize), select: summarySelect }),
    ]);
    return toPage(rows.map((r) => this.summary(r)), total, q.page, q.pageSize);
  }

  async get(actor: Actor, id: string): Promise<AdminUserDetailDto> {
    const u = await this.prisma.client.user.findUnique({
      where: { id },
      select: {
        ...summarySelect,
        suspendedAt: true,
        suspendedReason: true,
        deactivatedAt: true,
        preferredLocale: true,
        memberships: { orderBy: { createdAt: "asc" }, select: { role: true, status: true, createdAt: true, house: { select: { slug: true, name: true } } } },
        registrations: { orderBy: { createdAt: "desc" }, take: 100, select: { status: true, createdAt: true, house: { select: { slug: true, name: true } }, auction: { select: { slug: true, title: true } } } },
      },
    });
    if (!u) throw notFound("User");
    const [activeSessions, lastSignIn] = await Promise.all([
      this.prisma.client.session.count({ where: { userId: id, expiresAt: { gt: new Date() } } }),
      this.prisma.client.auditEvent.findFirst({ where: { actorUserId: id, action: "auth.sign_in" }, orderBy: { occurredAt: "desc" }, select: { occurredAt: true } }),
    ]);
    return {
      ...this.summary(u),
      suspendedAt: u.suspendedAt?.toISOString() ?? null,
      suspendedReason: u.suspendedReason,
      deactivatedAt: u.deactivatedAt?.toISOString() ?? null,
      preferredLocale: u.preferredLocale,
      activeSessions,
      lastSignInAt: lastSignIn?.occurredAt.toISOString() ?? null,
      memberships: u.memberships.map((m) => ({ house: m.house, role: m.role, status: m.status, createdAt: m.createdAt.toISOString() })),
      registrations: u.registrations.map((r) => ({ house: r.house, auction: r.auction, status: r.status, createdAt: r.createdAt.toISOString() })),
      isSelf: u.id === actor.userId,
    };
  }

  /** Re-authentication + reason + never on oneself. Returns the target row. */
  private async authorise(actor: Actor, id: string, password: string, reason: string) {
    if (id === actor.userId) throw forbidden("CANNOT_ACT_ON_OWN_ACCOUNT");
    if (!reason || reason.trim().length < 5) throw invalid("reason", "REASON_REQUIRED");
    if (!(await this.auth.verifyPassword(actor.userId, password))) throw invalid("password", "INVALID_PASSWORD");
    const target = await this.prisma.client.user.findUnique({ where: { id }, select: { id: true, status: true, platformRole: true, emailVerified: true } });
    if (!target) throw notFound("User");
    return target;
  }

  /** At least one other ACTIVE super admin must remain after removing `targetId`'s access. */
  private async assertNotLastSuperAdmin(tx: Prisma.TransactionClient, targetId: string): Promise<void> {
    // Serialise every change of administrative access.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('platform:super-admins'))`;
    const others = await tx.user.count({ where: { platformRole: "SUPER_ADMIN", status: "ACTIVE", id: { not: targetId } } });
    if (others < 1) throw conflict("LAST_SUPER_ADMIN");
  }

  async suspend(actor: Actor, id: string, input: { password: string; reason: string }, requestId: string | null): Promise<AdminUserDetailDto> {
    const target = await this.authorise(actor, id, input.password, input.reason);
    if (target.status !== "ACTIVE") throw conflict(`USER_${target.status}`);
    const reason = input.reason.trim().slice(0, 500);
    await this.prisma.client.$transaction(async (tx) => {
      if (target.platformRole === "SUPER_ADMIN") await this.assertNotLastSuperAdmin(tx, id);
      await lockBidderExclusive(tx, id); // ordered with in-flight bid commands (package 03)
      await tx.user.update({ where: { id }, data: { status: "SUSPENDED", suspendedAt: new Date(), suspendedReason: reason } });
      const revoked = await tx.session.deleteMany({ where: { userId: id } });
      await this.audit.record({ actorUserId: actor.userId, action: "users.suspended", targetType: "user", targetId: id, requestId, metadata: { reason, previousStatus: target.status, sessionsRevoked: revoked.count } }, tx);
    });
    return this.get(actor, id);
  }

  async reactivate(actor: Actor, id: string, input: { password: string; reason: string }, requestId: string | null): Promise<AdminUserDetailDto> {
    const target = await this.authorise(actor, id, input.password, input.reason);
    // Self-deactivated accounts are the user's own decision and are not reactivated by administrators.
    if (target.status !== "SUSPENDED") throw conflict(`USER_${target.status}`);
    await this.prisma.client.$transaction(async (tx) => {
      await tx.user.update({ where: { id }, data: { status: "ACTIVE", suspendedAt: null, suspendedReason: null } });
      await this.audit.record({ actorUserId: actor.userId, action: "users.reactivated", targetType: "user", targetId: id, requestId, metadata: { reason: input.reason.trim().slice(0, 500) } }, tx);
    });
    return this.get(actor, id);
  }

  async revokeSessions(actor: Actor, id: string, input: { password: string; reason: string }, requestId: string | null): Promise<AdminUserDetailDto> {
    await this.authorise(actor, id, input.password, input.reason);
    await this.prisma.client.$transaction(async (tx) => {
      const revoked = await tx.session.deleteMany({ where: { userId: id } });
      await this.audit.record({ actorUserId: actor.userId, action: "users.sessions_revoked", targetType: "user", targetId: id, requestId, metadata: { reason: input.reason.trim().slice(0, 500), sessionsRevoked: revoked.count } }, tx);
    });
    return this.get(actor, id);
  }

  /** Grants or revokes SUPER_ADMIN for ANOTHER verified, active user. Sessions of a demoted admin are revoked. */
  async setPlatformRole(actor: Actor, id: string, input: { role: "USER" | "SUPER_ADMIN"; password: string; reason: string }, requestId: string | null): Promise<AdminUserDetailDto> {
    const target = await this.authorise(actor, id, input.password, input.reason);
    if (target.platformRole === input.role) throw conflict("ROLE_UNCHANGED");
    if (input.role === "SUPER_ADMIN" && (target.status !== "ACTIVE" || !target.emailVerified)) throw conflict("USER_NOT_ELIGIBLE");
    await this.prisma.client.$transaction(async (tx) => {
      if (input.role === "USER") await this.assertNotLastSuperAdmin(tx, id);
      else await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('platform:super-admins'))`;
      await tx.user.update({ where: { id }, data: { platformRole: input.role } });
      // A demoted administrator must sign in again so no session keeps elevated state.
      const revoked = input.role === "USER" ? (await tx.session.deleteMany({ where: { userId: id } })).count : 0;
      await this.audit.record({ actorUserId: actor.userId, action: "users.platform_role_changed", targetType: "user", targetId: id, requestId, metadata: { reason: input.reason.trim().slice(0, 500), previous: target.platformRole, next: input.role, sessionsRevoked: revoked } }, tx);
    });
    return this.get(actor, id);
  }
}
