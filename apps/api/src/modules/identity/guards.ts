import { type CanActivate, createParamDecorator, type ExecutionContext, Injectable, SetMetadata } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { hasPermission, hasPlatformPermission, type HouseRole, type Permission, type PlatformPermission } from "@find/contracts";
import type { Request } from "express";
import { forbidden, notFound, unauthenticated } from "../../common/errors.js";
import { PrismaService } from "../../database/prisma.service.js";
import { SettingsService } from "../settings/settings.service.js";
import { AuthService } from "./auth.service.js";

export interface Actor {
  userId: string;
  email: string;
  name: string;
  emailVerified: boolean;
  platformRole: "USER" | "SUPER_ADMIN";
  sessionId: string;
  /** Phase 04.7: TOTP two-factor authentication is active on the account. */
  twoFactorEnabled: boolean;
}

/** House context resolved from the URL and the actor's membership — never from client input. */
export interface HouseContext {
  id: string;
  slug: string;
  name: string;
  status: "ACTIVE" | "SUSPENDED";
  role: HouseRole;
  membershipId: string;
}

export interface AuthedRequest extends Request {
  actor?: Actor | null;
  house?: HouseContext;
  requestId?: string;
}

/** Permissions that remain usable while a house is suspended (read-only workspace). */
const READ_ONLY_PERMISSIONS: ReadonlySet<Permission> = new Set(["house.view", "team.view", "catalog.view", "bidders.view", "audit.view"]);

@Injectable()
export class SessionResolver {
  constructor(
    private readonly auth: AuthService,
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  /**
   * Phase 04.7: when the platform requires it (security.staffMfaRequired), every management
   * entry point — house workspaces, platform administration — refuses staff whose account has no
   * active two-factor authentication. Enforced here, on the API, so no client can skip it.
   */
  async assertStaffMfa(actor: Actor): Promise<void> {
    if (actor.twoFactorEnabled) return;
    if (await this.settings.platform<boolean>("security.staffMfaRequired")) throw forbidden("MFA_REQUIRED");
  }

  /** Resolves (once per request) the authenticated, active actor or null. */
  async resolve(req: AuthedRequest): Promise<Actor | null> {
    if (req.actor !== undefined) return req.actor;
    const session = await this.auth.getSession(req.headers);
    let actor: Actor | null = null;
    if (session) {
      const user = await this.prisma.client.user.findUnique({
        where: { id: session.user.id },
        select: { id: true, email: true, name: true, emailVerified: true, platformRole: true, status: true, twoFactorEnabled: true },
      });
      if (user && user.status === "ACTIVE") {
        actor = { userId: user.id, email: user.email, name: user.name, emailVerified: user.emailVerified, platformRole: user.platformRole, sessionId: session.session.id, twoFactorEnabled: user.twoFactorEnabled === true };
      }
    }
    req.actor = actor;
    return actor;
  }
}

/** Requires an authenticated, active user. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly sessions: SessionResolver) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const actor = await this.sessions.resolve(context.switchToHttp().getRequest<AuthedRequest>());
    if (!actor) throw unauthenticated();
    return true;
  }
}

/** Requires the platform SUPER_ADMIN role (explicit, audited; no impersonation). */
@Injectable()
export class SuperAdminGuard implements CanActivate {
  constructor(private readonly sessions: SessionResolver) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const actor = await this.sessions.resolve(context.switchToHttp().getRequest<AuthedRequest>());
    if (!actor) throw unauthenticated();
    if (actor.platformRole !== "SUPER_ADMIN") throw forbidden();
    await this.sessions.assertStaffMfa(actor);
    return true;
  }
}

const PLATFORM_PERMISSION_KEY = "find:platform-permission";
export const RequirePlatformPermission = (permission: PlatformPermission) => SetMetadata(PLATFORM_PERMISSION_KEY, permission);

/**
 * Platform administration guard (Phase 04.5). Requires an authenticated, active user whose
 * platform role grants the declared platform permission. Fails closed when a handler forgets to
 * declare one. Platform administrators are NOT members of houses: platform oversight goes through
 * these explicitly authorised /admin endpoints, never through house workspaces.
 */
@Injectable()
export class PlatformPermissionGuard implements CanActivate {
  constructor(
    private readonly sessions: SessionResolver,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const permission = this.reflector.getAllAndOverride<PlatformPermission | undefined>(PLATFORM_PERMISSION_KEY, [context.getHandler(), context.getClass()]);
    if (!permission) throw new Error(`Handler ${context.getClass().name}.${context.getHandler().name} has no @RequirePlatformPermission`);
    const actor = await this.sessions.resolve(context.switchToHttp().getRequest<AuthedRequest>());
    if (!actor) throw unauthenticated();
    if (!hasPlatformPermission(actor.platformRole, permission)) throw forbidden();
    await this.sessions.assertStaffMfa(actor);
    return true;
  }
}

const PERMISSION_KEY = "find:permission";
export const RequirePermission = (permission: Permission) => SetMetadata(PERMISSION_KEY, permission);

/**
 * Tenant guard for /manage/houses/:houseSlug/*. Resolves the house from the URL, requires an
 * ACTIVE membership of the authenticated user and the declared permission. Non-members get 404
 * (house existence is not disclosed); members without the permission get 403. Fails closed if a
 * handler forgets to declare its permission.
 */
@Injectable()
export class HouseAccessGuard implements CanActivate {
  constructor(
    private readonly sessions: SessionResolver,
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const permission = this.reflector.getAllAndOverride<Permission | undefined>(PERMISSION_KEY, [context.getHandler(), context.getClass()]);
    if (!permission) throw new Error(`Handler ${context.getClass().name}.${context.getHandler().name} has no @RequirePermission`);

    const actor = await this.sessions.resolve(req);
    if (!actor) throw unauthenticated();

    const slug = req.params.houseSlug;
    if (typeof slug !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) throw notFound("House");
    const membership = await this.prisma.client.houseMembership.findFirst({
      where: { userId: actor.userId, status: "ACTIVE", house: { slug } },
      select: { id: true, role: true, house: { select: { id: true, slug: true, name: true, status: true } } },
    });
    if (!membership) throw notFound("House");
    if (!hasPermission(membership.role, permission)) throw forbidden();
    if (membership.house.status === "SUSPENDED" && !READ_ONLY_PERMISSIONS.has(permission)) throw forbidden("HOUSE_SUSPENDED");
    await this.sessions.assertStaffMfa(actor);

    req.house = { ...membership.house, role: membership.role, membershipId: membership.id };
    return true;
  }
}

export const CurrentActor = createParamDecorator((_: unknown, ctx: ExecutionContext): Actor => {
  const actor = ctx.switchToHttp().getRequest<AuthedRequest>().actor;
  if (!actor) throw unauthenticated();
  return actor;
});

export const CurrentHouse = createParamDecorator((_: unknown, ctx: ExecutionContext): HouseContext => {
  const house = ctx.switchToHttp().getRequest<AuthedRequest>().house;
  if (!house) throw new Error("CurrentHouse used without HouseAccessGuard");
  return house;
});

export const RequestId = createParamDecorator((_: unknown, ctx: ExecutionContext): string | null => ctx.switchToHttp().getRequest<AuthedRequest>().requestId ?? null);
