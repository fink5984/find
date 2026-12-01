import { Body, Controller, Get, Global, HttpCode, Module, Patch, Post, UseGuards } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiPropertyOptional, ApiProperty, ApiTags } from "@nestjs/swagger";
import { PLATFORM_ROLE_PERMISSIONS, ROLE_PERMISSIONS, type MeDto } from "@find/contracts";
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from "class-validator";
import { conflict, invalid } from "../../common/errors.js";
import { PrismaService } from "../../database/prisma.service.js";
import { lockBidderExclusive } from "../auction-engine/infrastructure/engine.repository.js";
import { AuditService } from "../audit/audit.service.js";
import { SettingsService } from "../settings/settings.service.js";
import { AuthService } from "./auth.service.js";
import { type Actor, AuthGuard, CurrentActor, HouseAccessGuard, PlatformPermissionGuard, RequestId, SessionResolver, SuperAdminGuard } from "./guards.js";

class UpdateMeDto {
  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ enum: ["he", "en"] })
  @IsOptional()
  @IsIn(["he", "en"])
  preferredLocale?: "he" | "en";
}

class DeactivateDto {
  @ApiProperty({ description: "Current password (re-authentication)" })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password: string;
}

@ApiTags("account")
@Controller("me")
@UseGuards(AuthGuard)
export class MeController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  @Get()
  @ApiOperation({ summary: "The signed-in user, with house memberships and effective permissions" })
  @ApiOkResponse({ description: "MeDto" })
  async me(@CurrentActor() actor: Actor): Promise<MeDto> {
    const user = await this.prisma.client.user.findUniqueOrThrow({
      where: { id: actor.userId },
      select: {
        id: true,
        name: true,
        email: true,
        emailVerified: true,
        platformRole: true,
        preferredLocale: true,
        createdAt: true,
        twoFactorEnabled: true,
        memberships: {
          where: { status: "ACTIVE" },
          orderBy: { createdAt: "asc" },
          select: { role: true, house: { select: { slug: true, name: true, status: true } } },
        },
      },
    });
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      emailVerified: user.emailVerified,
      platformRole: user.platformRole,
      platformPermissions: [...PLATFORM_ROLE_PERMISSIONS[user.platformRole]],
      preferredLocale: user.preferredLocale,
      createdAt: user.createdAt.toISOString(),
      memberships: user.memberships.map((m) => ({ house: m.house, role: m.role, permissions: [...ROLE_PERMISSIONS[m.role]] })),
      twoFactorEnabled: user.twoFactorEnabled === true,
      // Staff accounts must enrol before entering management when the platform requires it.
      mfaRequired: (user.memberships.length > 0 || user.platformRole === "SUPER_ADMIN") && (await this.settings.platform<boolean>("security.staffMfaRequired")),
    };
  }

  @Patch()
  @ApiOperation({ summary: "Update profile (name, preferred language). Email and roles cannot be changed here." })
  async update(@CurrentActor() actor: Actor, @Body() body: UpdateMeDto, @RequestId() requestId: string | null): Promise<MeDto> {
    await this.prisma.client.user.update({
      where: { id: actor.userId },
      data: { ...(body.name !== undefined ? { name: body.name.trim() } : {}), ...(body.preferredLocale ? { preferredLocale: body.preferredLocale } : {}) },
    });
    await this.audit.record({ actorUserId: actor.userId, action: "account.profile_updated", targetType: "user", targetId: actor.userId, requestId, metadata: { fields: Object.keys(body) } });
    return this.me(actor);
  }

  @Post("deactivate")
  @HttpCode(200)
  @ApiOperation({ summary: "Deactivate the account (requires the current password). All sessions are revoked." })
  async deactivate(@CurrentActor() actor: Actor, @Body() body: DeactivateDto, @RequestId() requestId: string | null): Promise<{ status: "DEACTIVATED" }> {
    if (!(await this.auth.verifyPassword(actor.userId, body.password))) throw invalid("password", "INVALID_PASSWORD");
    const owned = await this.prisma.client.houseMembership.findMany({ where: { userId: actor.userId, role: "OWNER", status: "ACTIVE" }, select: { houseId: true } });
    for (const { houseId } of owned) {
      const owners = await this.prisma.client.houseMembership.count({ where: { houseId, role: "OWNER", status: "ACTIVE" } });
      if (owners <= 1) throw conflict("SOLE_OWNER");
    }
    await this.prisma.client.$transaction(async (tx) => {
      await lockBidderExclusive(tx, actor.userId); // ordered with in-flight bid commands (package 03)
      await tx.user.update({ where: { id: actor.userId }, data: { status: "DEACTIVATED", deactivatedAt: new Date() } });
      await tx.session.deleteMany({ where: { userId: actor.userId } });
      await this.audit.record({ actorUserId: actor.userId, action: "account.deactivated", targetType: "user", targetId: actor.userId, requestId }, tx);
    });
    return { status: "DEACTIVATED" };
  }
}

@Global()
@Module({
  controllers: [MeController],
  providers: [AuthService, SessionResolver, AuthGuard, SuperAdminGuard, HouseAccessGuard, PlatformPermissionGuard],
  exports: [AuthService, SessionResolver, AuthGuard, SuperAdminGuard, HouseAccessGuard, PlatformPermissionGuard],
})
export class IdentityModule {}
