import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { canAssignRole, canManageMember, type HouseRole, type InvitationDto, type InvitationPreviewDto, type MemberDto } from "@find/contracts";
import { conflict, forbidden, invalid, notFound } from "../../common/errors.js";
import { APP_CONFIG, type AppConfig } from "../../config/app-config.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import type { Actor, HouseContext } from "../identity/guards.js";
import { mailTemplates, MailService } from "../mail/mail.service.js";
import { assertStaffLimit } from "../settings/limits.js";
import { SettingsService } from "../settings/settings.service.js";

const INVITATION_TTL_MS = 7 * 24 * 60 * 60_000;

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

@Injectable()
export class TeamService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly settings: SettingsService,
  ) {}

  async list(house: HouseContext, actor: Actor): Promise<{ members: MemberDto[]; invitations: InvitationDto[] }> {
    const [members, invitations] = await Promise.all([
      this.prisma.client.houseMembership.findMany({
        where: { houseId: house.id, status: { not: "REMOVED" } },
        orderBy: [{ createdAt: "asc" }],
        select: { id: true, role: true, status: true, createdAt: true, user: { select: { id: true, name: true, email: true } } },
      }),
      this.prisma.client.houseInvitation.findMany({ where: { houseId: house.id, status: "PENDING" }, orderBy: { createdAt: "desc" } }),
    ]);
    const now = new Date();
    return {
      members: members.map((m) => ({ id: m.id, user: m.user, role: m.role, status: m.status, createdAt: m.createdAt.toISOString(), isSelf: m.user.id === actor.userId })),
      invitations: invitations.map((i) => ({ id: i.id, email: i.email, role: i.role, status: i.expiresAt < now ? "EXPIRED" : i.status, expiresAt: i.expiresAt.toISOString(), createdAt: i.createdAt.toISOString() })),
    };
  }

  /** Creates an invitation and emails the one-time link. Only the SHA-256 of the token is stored. */
  async invite(houseId: string, houseName: string, actorUserId: string, email: string, role: HouseRole, requestId: string | null, locale = "he"): Promise<InvitationDto> {
    const normalized = email.trim().toLowerCase();
    const member = await this.prisma.client.houseMembership.findFirst({ where: { houseId, status: { not: "REMOVED" }, user: { email: normalized } }, select: { id: true } });
    if (member) throw conflict("ALREADY_A_MEMBER");
    await assertStaffLimit(this.prisma.client, this.settings, houseId);
    // A new invitation replaces any pending one for the same address.
    await this.prisma.client.houseInvitation.updateMany({ where: { houseId, email: normalized, status: "PENDING" }, data: { status: "REVOKED" } });
    const token = randomBytes(32).toString("base64url");
    const inv = await this.prisma.client.houseInvitation.create({
      data: { houseId, email: normalized, role, tokenHash: hashToken(token), invitedById: actorUserId, expiresAt: new Date(Date.now() + INVITATION_TTL_MS) },
    });
    await this.mail.send({ to: normalized, ...mailTemplates.invitation(`${this.config.publicWebUrl}/${locale}/invite/${token}`, houseName, role), fromName: await this.settings.senderName(houseId) });
    await this.audit.record({ actorUserId, houseId, action: "team.invited", targetType: "house_invitation", targetId: inv.id, requestId, metadata: { role } });
    return { id: inv.id, email: inv.email, role: inv.role, status: inv.status, expiresAt: inv.expiresAt.toISOString(), createdAt: inv.createdAt.toISOString() };
  }

  async inviteFromHouse(house: HouseContext, actor: Actor, email: string, role: HouseRole, requestId: string | null): Promise<InvitationDto> {
    if (!canAssignRole(house.role, role)) throw forbidden("ROLE_NOT_ASSIGNABLE");
    return this.invite(house.id, house.name, actor.userId, email, role, requestId);
  }

  async revokeInvitation(house: HouseContext, actor: Actor, id: string, requestId: string | null): Promise<void> {
    const inv = await this.prisma.client.houseInvitation.findFirst({ where: { id, houseId: house.id, status: "PENDING" } });
    if (!inv) throw notFound("Invitation");
    if (!canAssignRole(house.role, inv.role)) throw forbidden("ROLE_NOT_ASSIGNABLE");
    await this.prisma.client.houseInvitation.update({ where: { id }, data: { status: "REVOKED" } });
    await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "team.invitation_revoked", targetType: "house_invitation", targetId: id, requestId });
  }

  private async member(house: HouseContext, actor: Actor, membershipId: string) {
    const m = await this.prisma.client.houseMembership.findFirst({ where: { id: membershipId, houseId: house.id, status: { not: "REMOVED" } }, select: { id: true, role: true, status: true, userId: true } });
    if (!m) throw notFound("Member");
    if (m.userId === actor.userId) throw forbidden("CANNOT_CHANGE_OWN_MEMBERSHIP");
    if (!canManageMember(house.role, m.role)) throw forbidden("MEMBER_NOT_MANAGEABLE");
    return m;
  }

  async changeRole(house: HouseContext, actor: Actor, membershipId: string, role: HouseRole, requestId: string | null): Promise<void> {
    const m = await this.member(house, actor, membershipId);
    if (!canAssignRole(house.role, role)) throw forbidden("ROLE_NOT_ASSIGNABLE");
    await this.prisma.client.houseMembership.update({ where: { id: m.id }, data: { role } });
    await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "team.role_changed", targetType: "house_membership", targetId: m.id, requestId, metadata: { from: m.role, to: role } });
  }

  async setStatus(house: HouseContext, actor: Actor, membershipId: string, status: "ACTIVE" | "SUSPENDED" | "REMOVED", requestId: string | null): Promise<void> {
    const m = await this.member(house, actor, membershipId);
    await this.prisma.client.houseMembership.update({ where: { id: m.id }, data: { status } });
    await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: `team.member_${status.toLowerCase()}`, targetType: "house_membership", targetId: m.id, requestId, metadata: { from: m.status } });
  }

  /* -------------------------- acceptance ------------------------- */

  private async findByToken(token: string) {
    if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw notFound("Invitation");
    const inv = await this.prisma.client.houseInvitation.findUnique({ where: { tokenHash: hashToken(token) }, include: { house: { select: { id: true, name: true, slug: true, status: true } } } });
    if (!inv) throw notFound("Invitation");
    return inv;
  }

  async preview(token: string): Promise<InvitationPreviewDto> {
    const inv = await this.findByToken(token);
    const status = inv.status === "PENDING" && inv.expiresAt < new Date() ? "EXPIRED" : inv.status;
    return { house: { name: inv.house.name, slug: inv.house.slug }, role: inv.role, email: inv.email, status, expiresAt: inv.expiresAt.toISOString() };
  }

  /**
   * The signed-in user accepts. Their account email must equal the invited address. Following
   * the emailed one-time link proves control of the inbox, so the email is marked verified.
   */
  async accept(token: string, actor: Actor, requestId: string | null): Promise<{ houseSlug: string; role: HouseRole }> {
    const inv = await this.findByToken(token);
    if (inv.status !== "PENDING") throw conflict(`INVITATION_${inv.status}`);
    if (inv.expiresAt < new Date()) throw conflict("INVITATION_EXPIRED");
    if (inv.email !== actor.email.toLowerCase()) throw forbidden("INVITATION_EMAIL_MISMATCH");
    if (inv.house.status !== "ACTIVE") throw forbidden("HOUSE_SUSPENDED");

    await this.prisma.client.$transaction(async (tx) => {
      const claimed = await tx.houseInvitation.updateMany({ where: { id: inv.id, status: "PENDING" }, data: { status: "ACCEPTED", acceptedAt: new Date(), acceptedById: actor.userId } });
      if (claimed.count !== 1) throw conflict("INVITATION_ALREADY_USED");
      const existing = await tx.houseMembership.findUnique({ where: { houseId_userId: { houseId: inv.houseId, userId: actor.userId } } });
      if (existing && existing.status === "ACTIVE") throw conflict("ALREADY_A_MEMBER");
      if (existing) await tx.houseMembership.update({ where: { id: existing.id }, data: { role: inv.role, status: "ACTIVE", invitedById: inv.invitedById } });
      else await tx.houseMembership.create({ data: { houseId: inv.houseId, userId: actor.userId, role: inv.role, invitedById: inv.invitedById } });
      await tx.user.update({ where: { id: actor.userId }, data: { emailVerified: true } });
      await this.audit.record({ actorUserId: actor.userId, houseId: inv.houseId, action: "team.invitation_accepted", targetType: "house_invitation", targetId: inv.id, requestId, metadata: { role: inv.role } }, tx);
    });
    return { houseSlug: inv.house.slug, role: inv.role };
  }

  /** Scheduler: marks expired invitations. */
  async expireInvitations(now = new Date()): Promise<number> {
    return (await this.prisma.client.houseInvitation.updateMany({ where: { status: "PENDING", expiresAt: { lt: now } }, data: { status: "EXPIRED" } })).count;
  }

  /** Ensures an invited role is valid (used by platform admin for the initial owner). */
  static assertRole(role: string): asserts role is HouseRole {
    if (!["OWNER", "MANAGER", "CATALOG_EDITOR", "AUCTIONEER", "SUPPORT", "READ_ONLY"].includes(role)) throw invalid("role", "INVALID_ROLE");
  }
}
