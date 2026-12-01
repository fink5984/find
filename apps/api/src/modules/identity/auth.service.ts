import { createHash, randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { BRAND } from "@find/config";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import { twoFactor } from "better-auth/plugins";
import type { IncomingHttpHeaders } from "node:http";
import { JsonLogger } from "../../common/logger.js";
import { APP_CONFIG, type AppConfig } from "../../config/app-config.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { mailTemplates, MailService } from "../mail/mail.service.js";
import { SettingsService } from "../settings/settings.service.js";

interface AuthInstance {
  api: { getSession(input: { headers: Headers }): Promise<{ user: { id: string }; session: { id: string } } | null> };
  $context: Promise<{ password: { hash(password: string): Promise<string>; verify(input: { hash: string; password: string }): Promise<boolean> } }>;
}

/** Per-account brute-force protection (independent of IP-based rate limiting). */
export const LOGIN_THROTTLE = { maxFailures: 8, windowMs: 15 * 60_000, lockMs: 15 * 60_000 } as const;

export function emailHash(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

/**
 * Identity is delegated to Better Auth (maintained library): salted scrypt password hashing,
 * database sessions in HTTP-only cookies, email verification, password reset, session listing
 * and revocation, origin/CSRF checks and rate limiting. We add: account lockout, deactivation
 * enforcement, audit events and our outbox mailer. No custom cryptography.
 */
@Injectable()
export class AuthService {
  // Explicit structural type of what this service uses: the full inferred type (with the two-factor
  // plugin) references zod internals that TypeScript cannot emit in declarations.
  readonly auth: AuthInstance;
  readonly handler;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    private readonly logger: JsonLogger,
    private readonly settings: SettingsService,
  ) {
    const db = prisma.client;
    const instance = betterAuth({
      appName: BRAND.name,
      baseURL: config.publicWebUrl,
      basePath: "/api/auth",
      secret: config.authSecret,
      trustedOrigins: config.webOrigins,
      database: prismaAdapter(db, { provider: "postgresql" }),
      emailAndPassword: {
        enabled: true,
        requireEmailVerification: true,
        autoSignIn: false,
        minPasswordLength: 10,
        maxPasswordLength: 128,
        resetPasswordTokenExpiresIn: 60 * 60,
        revokeSessionsOnPasswordReset: true,
        sendResetPassword: async ({ user, url }) => {
          await this.mail.send({ to: user.email, ...mailTemplates.resetPassword(url) });
        },
      },
      emailVerification: {
        sendOnSignUp: true,
        sendOnSignIn: true,
        autoSignInAfterVerification: true,
        expiresIn: 24 * 60 * 60,
        sendVerificationEmail: async ({ user, url }) => {
          await this.mail.send({ to: user.email, ...mailTemplates.verifyEmail(url) });
        },
      },
      user: { deleteUser: { enabled: false }, changeEmail: { enabled: false } },
      // Phase 04.7: TOTP two-factor authentication (RFC 6238) with single-use backup codes for
      // recovery. Enabling requires the current password and a first valid code; sign-in of an
      // enrolled account completes only after a code is verified. Enforcement for staff is in the
      // API guards (security.staffMfaRequired).
      plugins: [twoFactor({ issuer: BRAND.name, backupCodeOptions: { amount: 10, length: 10 } })],
      session: { expiresIn: 7 * 24 * 60 * 60, updateAge: 24 * 60 * 60, freshAge: 15 * 60 },
      rateLimit: {
        enabled: config.rateLimitEnabled,
        storage: "database",
        window: 60,
        max: 120,
        customRules: {
          "/sign-in/email": { window: 60, max: 20 },
          "/sign-up/email": { window: 60, max: 10 },
          "/request-password-reset": { window: 300, max: 5 },
          "/forget-password": { window: 300, max: 5 },
          "/send-verification-email": { window: 300, max: 5 },
          "/change-password": { window: 60, max: 10 },
          "/two-factor/verify-totp": { window: 60, max: 10 },
          "/two-factor/verify-backup-code": { window: 60, max: 10 },
          "/two-factor/enable": { window: 60, max: 10 },
          "/two-factor/disable": { window: 60, max: 10 },
        },
      },
      advanced: {
        cookiePrefix: "find",
        useSecureCookies: config.publicWebUrl.startsWith("https://"),
        defaultCookieAttributes: { sameSite: "lax", httpOnly: true },
        // Phase 04.6: one session for the public site and the management system. Same origin today;
        // when they move to sibling sub-domains (find.example.com / manage.find.example.com) the
        // HttpOnly session cookie is scoped to the parent domain via AUTH_COOKIE_DOMAIN. No token is
        // ever passed in a URL.
        ...(config.authCookieDomain ? { crossSubDomainCookies: { enabled: true, domain: config.authCookieDomain } } : {}),
        database: { generateId: () => randomUUID() },
        // The API sits behind the web app's same-origin proxy; it must not be exposed directly.
        ipAddress: { ipAddressHeaders: ["x-forwarded-for"] },
      },
      databaseHooks: {
        session: {
          create: {
            before: async (session) => {
              const user = await db.user.findUnique({ where: { id: session.userId }, select: { status: true } });
              if (!user || user.status !== "ACTIVE") throw new APIError("FORBIDDEN", { message: "ACCOUNT_DEACTIVATED" });
            },
          },
        },
      },
      hooks: {
        before: createAuthMiddleware(async (ctx) => {
          // Phase 04.5: public registration can be closed by a platform administrator (registration.open).
          if (ctx.path === "/sign-up/email" && !(await this.settings.platform<boolean>("registration.open"))) {
            // Closed public registration must not break house invitations: an address with a
            // pending, unexpired invitation may still create its account.
            const invitedEmail = typeof ctx.body?.email === "string" ? ctx.body.email.trim().toLowerCase() : "";
            const invited = invitedEmail ? await db.houseInvitation.findFirst({ where: { email: invitedEmail, status: "PENDING", expiresAt: { gt: new Date() } }, select: { id: true } }) : null;
            if (!invited) throw new APIError("FORBIDDEN", { message: "REGISTRATION_CLOSED" });
          }
          if (ctx.path !== "/sign-in/email") return;
          const email = typeof ctx.body?.email === "string" ? ctx.body.email : "";
          if (!email) return;
          const row = await db.loginThrottle.findUnique({ where: { emailHash: emailHash(email) } });
          if (row?.lockedUntil && row.lockedUntil > new Date()) {
            throw new APIError("TOO_MANY_REQUESTS", { message: "ACCOUNT_TEMPORARILY_LOCKED" });
          }
        }),
        after: createAuthMiddleware(async (ctx) => {
          const returned = ctx.context.returned as unknown;
          const failed = returned instanceof APIError || (returned instanceof Error && "status" in returned);
          const requestId = ctx.headers?.get("x-request-id") ?? null;
          try {
            await this.afterAuth(ctx.path, failed, ctx.body as Record<string, unknown> | undefined, returned, ctx.context.newSession?.user.id ?? null, requestId);
          } catch (error) {
            this.logger.event("error", "auth_after_hook_failed", { path: ctx.path, error: error instanceof Error ? error.message : String(error) });
          }
        }),
      },
    });
    this.auth = instance as unknown as AuthInstance;
    this.handler = toNodeHandler(instance);
  }

  /** Resolves the session from request headers (cookie). Null when absent/expired/revoked. */
  async getSession(headers: IncomingHttpHeaders) {
    return this.auth.api.getSession({ headers: fromNodeHeaders(headers) });
  }

  /** Verifies a user's current password with the library's own hasher. */
  async verifyPassword(userId: string, password: string): Promise<boolean> {
    const account = await this.prisma.client.account.findFirst({ where: { userId, providerId: "credential" }, select: { password: true } });
    if (!account?.password) return false;
    const ctx = await this.auth.$context;
    return ctx.password.verify({ hash: account.password, password });
  }

  /** Hashes a password with the library's hasher (used by the development user seeder only). */
  async hashPassword(password: string): Promise<string> {
    const ctx = await this.auth.$context;
    return ctx.password.hash(password);
  }

  private async afterAuth(path: string, failed: boolean, body: Record<string, unknown> | undefined, returned: unknown, sessionUserId: string | null, requestId: string | null): Promise<void> {
    const db = this.prisma.client;
    if (path === "/sign-in/email") {
      const email = typeof body?.email === "string" ? body.email : "";
      if (!email) return;
      const key = emailHash(email);
      if (failed) {
        const now = new Date();
        const row = await db.loginThrottle.findUnique({ where: { emailHash: key } });
        const inWindow = row && now.getTime() - row.windowStart.getTime() < LOGIN_THROTTLE.windowMs;
        const failures = inWindow ? row.failures + 1 : 1;
        const lockedUntil = failures >= LOGIN_THROTTLE.maxFailures ? new Date(now.getTime() + LOGIN_THROTTLE.lockMs) : null;
        await db.loginThrottle.upsert({
          where: { emailHash: key },
          create: { emailHash: key, failures, windowStart: now, lockedUntil },
          update: { failures, windowStart: inWindow ? row.windowStart : now, lockedUntil },
        });
        await this.audit.record({ actorUserId: null, action: lockedUntil ? "auth.account_locked" : "auth.sign_in_failed", targetType: "account", targetId: key.slice(0, 16), requestId });
      } else if (sessionUserId) {
        await db.loginThrottle.deleteMany({ where: { emailHash: key } });
        await this.audit.record({ actorUserId: sessionUserId, action: "auth.sign_in", targetType: "user", targetId: sessionUserId, requestId });
      }
      return;
    }
    if (failed) return;
    const userId = sessionUserId ?? userIdFrom(returned);
    const actions: Record<string, string> = {
      "/sign-up/email": "auth.sign_up",
      "/verify-email": "auth.email_verified",
      "/reset-password": "auth.password_reset",
      "/change-password": "auth.password_changed",
      "/sign-out": "auth.sign_out",
      "/revoke-session": "auth.session_revoked",
      "/revoke-other-sessions": "auth.sessions_revoked",
      "/revoke-sessions": "auth.sessions_revoked",
      "/two-factor/enable": "auth.two_factor_enrolment_started",
      "/two-factor/verify-totp": "auth.two_factor_verified",
      "/two-factor/verify-backup-code": "auth.two_factor_backup_code_used",
      "/two-factor/disable": "auth.two_factor_disabled",
      "/two-factor/generate-backup-codes": "auth.two_factor_backup_codes_regenerated",
    };
    const action = actions[path];
    if (action) await this.audit.record({ actorUserId: userId, action, targetType: "user", targetId: userId, requestId });
  }
}

function userIdFrom(returned: unknown): string | null {
  if (returned && typeof returned === "object" && "user" in returned) {
    const user = (returned as { user?: { id?: unknown } }).user;
    return typeof user?.id === "string" ? user.id : null;
  }
  return null;
}
