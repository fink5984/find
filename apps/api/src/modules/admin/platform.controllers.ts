import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, UploadedFile, UseGuards, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiConsumes, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import {
  ADMIN_USER_STATUSES,
  COMMISSION_BASES,
  FEATURED_KINDS,
  MEDIA_LIMITS,
  PLATFORM_ASSET_PURPOSES,
  SLUG_MAX_LENGTH,
  SLUG_PATTERN,
  SUPPORTED_CURRENCIES,
  type AdminBroadcastsDto,
  type AdminCategoryDto,
  type AdminUserDetailDto,
  type AdminUserSummaryDto,
  type AuditEventDto,
  type CommissionAgreementDto,
  type ContentBlockDto,
  type EffectiveCommissionDto,
  type FeaturedItemDto,
  type IntegrationDto,
  type IntegrationTestResultDto,
  type PageDto,
  type PlatformAssetDto,
  type PlatformAssetPurpose,
  type PublicHomeContentDto,
  type SecurityOverviewDto,
  type SystemHealthDto,
} from "@find/contracts";
import { Transform } from "class-transformer";
import { IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from "class-validator";
import { HouseSlugPipe } from "../../common/params.js";
import { PageQueryDto } from "../../common/pagination.js";
import { AuditService } from "../audit/audit.service.js";
import { type Actor, CurrentActor, PlatformPermissionGuard, RequestId, RequirePlatformPermission } from "../identity/guards.js";
import { AdminService } from "./admin.service.js";
import { PlatformAssetsService } from "./assets.service.js";
import { AdminCategoriesService } from "./categories.service.js";
import { ContentService } from "./content.service.js";
import { PricingService } from "./pricing.service.js";
import { SystemService } from "./system.service.js";
import { AdminUsersService } from "./users.service.js";

const UUID = new ParseUUIDPipe({ version: undefined, errorHttpStatusCode: 404 });
const emptyToNull = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() || null : value);
const MINOR = /^[0-9]{1,16}$/;

/* ======================================================================== */
/* Users                                                                     */
/* ======================================================================== */

class UserListQuery extends PageQueryDto {
  @ApiPropertyOptional({ description: "Name or email" }) @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional({ enum: ADMIN_USER_STATUSES }) @IsOptional() @IsIn(ADMIN_USER_STATUSES) status?: (typeof ADMIN_USER_STATUSES)[number];
  @ApiPropertyOptional({ enum: ["USER", "SUPER_ADMIN"] }) @IsOptional() @IsIn(["USER", "SUPER_ADMIN"]) role?: "USER" | "SUPER_ADMIN";
  @ApiPropertyOptional({ enum: ["true", "false"] }) @IsOptional() @IsIn(["true", "false"]) verified?: "true" | "false";
}

class SecurityActionDto {
  @ApiProperty({ description: "The acting administrator's current password (re-authentication)" }) @IsString() @MinLength(1) @MaxLength(128) password: string;
  @ApiProperty({ minLength: 5 }) @IsString() @MinLength(5) @MaxLength(500) reason: string;
}

class PlatformRoleDto extends SecurityActionDto {
  @ApiProperty({ enum: ["USER", "SUPER_ADMIN"] }) @IsIn(["USER", "SUPER_ADMIN"]) role: "USER" | "SUPER_ADMIN";
}

@ApiTags("platform-admin")
@Controller("admin/users")
@UseGuards(PlatformPermissionGuard)
export class AdminUsersController {
  constructor(
    private readonly users: AdminUsersService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePlatformPermission("platform.users")
  list(@Query() q: UserListQuery): Promise<PageDto<AdminUserSummaryDto>> {
    return this.users.list({ q: q.q ?? undefined, status: q.status, role: q.role, verified: q.verified === undefined ? undefined : q.verified === "true", page: q.page, pageSize: q.pageSize });
  }

  @Get(":id")
  @RequirePlatformPermission("platform.users")
  get(@CurrentActor() actor: Actor, @Param("id", UUID) id: string): Promise<AdminUserDetailDto> {
    return this.users.get(actor, id);
  }

  @Get(":id/audit")
  @RequirePlatformPermission("platform.audit")
  history(@Param("id", UUID) id: string, @Query() q: PageQueryDto): Promise<PageDto<AuditEventDto>> {
    return this.audit.list({ involvingUserId: id }, q.page, q.pageSize);
  }

  @Post(":id/suspend")
  @HttpCode(200)
  @RequirePlatformPermission("platform.users.security")
  @ApiOperation({ summary: "Suspend another user (re-authentication + reason; sessions revoked; last super admin protected)" })
  suspend(@CurrentActor() actor: Actor, @Param("id", UUID) id: string, @Body() body: SecurityActionDto, @RequestId() rid: string | null): Promise<AdminUserDetailDto> {
    return this.users.suspend(actor, id, body, rid);
  }

  @Post(":id/reactivate")
  @HttpCode(200)
  @RequirePlatformPermission("platform.users.security")
  reactivate(@CurrentActor() actor: Actor, @Param("id", UUID) id: string, @Body() body: SecurityActionDto, @RequestId() rid: string | null): Promise<AdminUserDetailDto> {
    return this.users.reactivate(actor, id, body, rid);
  }

  @Post(":id/revoke-sessions")
  @HttpCode(200)
  @RequirePlatformPermission("platform.users.security")
  revokeSessions(@CurrentActor() actor: Actor, @Param("id", UUID) id: string, @Body() body: SecurityActionDto, @RequestId() rid: string | null): Promise<AdminUserDetailDto> {
    return this.users.revokeSessions(actor, id, body, rid);
  }

  @Post(":id/platform-role")
  @HttpCode(200)
  @RequirePlatformPermission("platform.users.security")
  @ApiOperation({ summary: "Grant or revoke SUPER_ADMIN for another verified user (never oneself; last admin protected)" })
  platformRole(@CurrentActor() actor: Actor, @Param("id", UUID) id: string, @Body() body: PlatformRoleDto, @RequestId() rid: string | null): Promise<AdminUserDetailDto> {
    return this.users.setPlatformRole(actor, id, body, rid);
  }
}

/* ======================================================================== */
/* Categories                                                                */
/* ======================================================================== */

class CategoryBody {
  @ApiProperty() @IsString() @MaxLength(SLUG_MAX_LENGTH) @Matches(SLUG_PATTERN) slug: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(120) nameHe: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(120) nameEn: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(emptyToNull) @IsUUID() parentId?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100000) sortOrder?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isFeatured?: boolean;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(emptyToNull) @IsUUID() imageAssetId?: string | null;
}

class CategoryPatchBody {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(SLUG_MAX_LENGTH) @Matches(SLUG_PATTERN) slug?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(1) @MaxLength(120) nameHe?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(1) @MaxLength(120) nameEn?: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(emptyToNull) @ValidateIf((_, v) => v !== null) @IsUUID() parentId?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100000) sortOrder?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isFeatured?: boolean;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(emptyToNull) @ValidateIf((_, v) => v !== null) @IsUUID() imageAssetId?: string | null;
  @ApiPropertyOptional({ description: "updatedAt last read (optimistic concurrency)" }) @IsOptional() @IsISO8601() expectedUpdatedAt?: string;
}

class ReassignBody {
  @ApiProperty() @IsUUID() targetCategoryId: string;
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(500) reason: string;
}

@ApiTags("platform-admin")
@Controller("admin/categories")
@UseGuards(PlatformPermissionGuard)
export class AdminCategoriesController {
  constructor(private readonly categories: AdminCategoriesService) {}

  @Get()
  @RequirePlatformPermission("platform.view")
  list(): Promise<AdminCategoryDto[]> {
    return this.categories.list();
  }

  @Post()
  @RequirePlatformPermission("platform.categories")
  create(@CurrentActor() actor: Actor, @Body() body: CategoryBody, @RequestId() rid: string | null): Promise<AdminCategoryDto> {
    return this.categories.create(actor.userId, body, rid);
  }

  @Patch(":id")
  @RequirePlatformPermission("platform.categories")
  update(@CurrentActor() actor: Actor, @Param("id", UUID) id: string, @Body() body: CategoryPatchBody, @RequestId() rid: string | null): Promise<AdminCategoryDto> {
    return this.categories.update(actor.userId, id, body, rid);
  }

  @Post(":id/reassign")
  @HttpCode(200)
  @RequirePlatformPermission("platform.categories")
  @ApiOperation({ summary: "Move the category's operational lots to another category (historical lots keep theirs)" })
  reassign(@CurrentActor() actor: Actor, @Param("id", UUID) id: string, @Body() body: ReassignBody, @RequestId() rid: string | null) {
    return this.categories.reassign(actor.userId, id, body, rid);
  }

  @Delete(":id")
  @HttpCode(204)
  @RequirePlatformPermission("platform.categories")
  @ApiOperation({ summary: "Delete a category with no lots and no children (409 otherwise)" })
  remove(@CurrentActor() actor: Actor, @Param("id", UUID) id: string, @RequestId() rid: string | null): Promise<void> {
    return this.categories.remove(actor.userId, id, rid);
  }
}

/* ======================================================================== */
/* Pricing                                                                   */
/* ======================================================================== */

class CommissionBody {
  @ApiProperty({ description: "Basis points (1250 = 12.50%)" }) @IsInt() @Min(0) @Max(10000) rateBps: number;
  @ApiProperty({ enum: COMMISSION_BASES }) @IsIn(COMMISSION_BASES) basis: (typeof COMMISSION_BASES)[number];
  @ApiPropertyOptional({ enum: SUPPORTED_CURRENCIES, nullable: true }) @IsOptional() @Transform(emptyToNull) @ValidateIf((_, v) => v !== null) @IsIn(SUPPORTED_CURRENCIES) currency?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(emptyToNull) @ValidateIf((_, v) => v !== null) @IsString() @Matches(MINOR) minimumFeeMinor?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(emptyToNull) @ValidateIf((_, v) => v !== null) @IsString() @Matches(MINOR) fixedFeeMinor?: string | null;
  @ApiProperty() @IsISO8601({ strict: true }) effectiveFrom: string;
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(500) reason: string;
}

@ApiTags("platform-admin")
@Controller("admin/pricing")
@UseGuards(PlatformPermissionGuard)
export class AdminPricingController {
  constructor(
    private readonly pricing: PricingService,
    private readonly admin: AdminService,
  ) {}

  @Get("commission")
  @RequirePlatformPermission("platform.view")
  @ApiOperation({ summary: "Platform default commission history and the house agreements in force" })
  async overview(): Promise<{ platform: CommissionAgreementDto[]; houses: CommissionAgreementDto[] }> {
    return { platform: await this.pricing.history(null), houses: await this.pricing.houseAgreements() };
  }

  @Post("commission")
  @RequirePlatformPermission("platform.pricing")
  @ApiOperation({ summary: "New version of the platform default commission (append-only, audited)" })
  createDefault(@CurrentActor() actor: Actor, @Body() body: CommissionBody, @RequestId() rid: string | null): Promise<CommissionAgreementDto> {
    return this.pricing.create(actor.userId, null, body, rid);
  }

  @Get("houses/:houseSlug/commission")
  @RequirePlatformPermission("platform.view")
  async houseHistory(@Param("houseSlug", HouseSlugPipe) slug: string): Promise<{ effective: EffectiveCommissionDto; history: CommissionAgreementDto[] }> {
    const id = await this.admin.idOf(slug);
    return { effective: await this.pricing.effectiveAt(id, new Date()), history: await this.pricing.history(id) };
  }

  @Post("houses/:houseSlug/commission")
  @RequirePlatformPermission("platform.pricing")
  async createForHouse(@CurrentActor() actor: Actor, @Param("houseSlug", HouseSlugPipe) slug: string, @Body() body: CommissionBody, @RequestId() rid: string | null): Promise<CommissionAgreementDto> {
    return this.pricing.create(actor.userId, await this.admin.idOf(slug), body, rid);
  }
}

/* ======================================================================== */
/* Website content                                                           */
/* ======================================================================== */

class FeaturedBody {
  @ApiProperty({ enum: FEATURED_KINDS }) @IsIn(FEATURED_KINDS) kind: (typeof FEATURED_KINDS)[number];
  @ApiProperty() @IsString() @Matches(SLUG_PATTERN) houseSlug: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @ValidateIf((_, v) => v !== null) @IsString() @Matches(SLUG_PATTERN) auctionSlug?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100000) position?: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(emptyToNull) @ValidateIf((_, v) => v !== null) @IsISO8601() startsAt?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(emptyToNull) @ValidateIf((_, v) => v !== null) @IsISO8601() endsAt?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isVisible?: boolean;
}

class FeaturedPatchBody {
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100000) position?: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(emptyToNull) @ValidateIf((_, v) => v !== null) @IsISO8601() startsAt?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(emptyToNull) @ValidateIf((_, v) => v !== null) @IsISO8601() endsAt?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isVisible?: boolean;
  @ApiProperty() @IsInt() @Min(1) expectedVersion: number;
}

class BlockBody {
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(80) eyebrowHe?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(80) eyebrowEn?: string | null;
  @ApiProperty() @IsString() @MaxLength(160) titleHe: string;
  @ApiProperty() @IsString() @MaxLength(160) titleEn: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(600) bodyHe?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(600) bodyEn?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(100000) position?: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(emptyToNull) @ValidateIf((_, v) => v !== null) @IsISO8601() startsAt?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(emptyToNull) @ValidateIf((_, v) => v !== null) @IsISO8601() endsAt?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isVisible?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) expectedVersion?: number;
}

class HomeQuery {
  @ApiPropertyOptional({ enum: ["he", "en"] }) @IsOptional() @IsIn(["he", "en"]) locale?: "he" | "en";
}

@ApiTags("platform-admin")
@Controller("admin/content")
@UseGuards(PlatformPermissionGuard)
export class AdminContentController {
  constructor(private readonly content: ContentService) {}

  @Get("featured")
  @RequirePlatformPermission("platform.view")
  featured(): Promise<FeaturedItemDto[]> {
    return this.content.featured();
  }

  @Post("featured")
  @RequirePlatformPermission("platform.content")
  addFeatured(@CurrentActor() actor: Actor, @Body() body: FeaturedBody, @RequestId() rid: string | null): Promise<FeaturedItemDto> {
    return this.content.addFeatured(actor.userId, body, rid);
  }

  @Patch("featured/:id")
  @RequirePlatformPermission("platform.content")
  updateFeatured(@CurrentActor() actor: Actor, @Param("id", UUID) id: string, @Body() body: FeaturedPatchBody, @RequestId() rid: string | null): Promise<FeaturedItemDto> {
    return this.content.updateFeatured(actor.userId, id, body, rid);
  }

  @Delete("featured/:id")
  @HttpCode(204)
  @RequirePlatformPermission("platform.content")
  removeFeatured(@CurrentActor() actor: Actor, @Param("id", UUID) id: string, @RequestId() rid: string | null): Promise<void> {
    return this.content.removeFeatured(actor.userId, id, rid);
  }

  @Get("blocks")
  @RequirePlatformPermission("platform.view")
  blocks(): Promise<ContentBlockDto[]> {
    return this.content.blocks();
  }

  @Post("blocks")
  @RequirePlatformPermission("platform.content")
  createBlock(@CurrentActor() actor: Actor, @Body() body: BlockBody, @RequestId() rid: string | null): Promise<ContentBlockDto> {
    return this.content.createBlock(actor.userId, body, rid);
  }

  @Put("blocks/:id")
  @RequirePlatformPermission("platform.content")
  updateBlock(@CurrentActor() actor: Actor, @Param("id", UUID) id: string, @Body() body: BlockBody, @RequestId() rid: string | null): Promise<ContentBlockDto> {
    return this.content.updateBlock(actor.userId, id, body, rid);
  }

  @Delete("blocks/:id")
  @HttpCode(204)
  @RequirePlatformPermission("platform.content")
  removeBlock(@CurrentActor() actor: Actor, @Param("id", UUID) id: string, @RequestId() rid: string | null): Promise<void> {
    return this.content.removeBlock(actor.userId, id, rid);
  }
}

@ApiTags("site")
@Controller("site")
export class PublicContentController {
  constructor(private readonly content: ContentService) {}

  @Get("home")
  @ApiOperation({ summary: "Homepage content: hero copy, featured auctions/houses/categories (publicly visible targets only)" })
  home(@Query() q: HomeQuery): Promise<PublicHomeContentDto> {
    return this.content.publicHome(q.locale ?? "he");
  }
}

/* ======================================================================== */
/* Platform assets + system                                                  */
/* ======================================================================== */

class AssetQuery {
  @ApiPropertyOptional({ enum: PLATFORM_ASSET_PURPOSES }) @IsOptional() @IsIn(PLATFORM_ASSET_PURPOSES) purpose?: PlatformAssetPurpose;
}

@ApiTags("platform-admin")
@Controller("admin")
@UseGuards(PlatformPermissionGuard)
export class AdminSystemController {
  constructor(
    private readonly assets: PlatformAssetsService,
    private readonly system: SystemService,
  ) {}

  @Get("assets")
  @RequirePlatformPermission("platform.view")
  listAssets(@Query() q: AssetQuery): Promise<PlatformAssetDto[]> {
    return this.assets.list(q.purpose);
  }

  @Post("assets/:purpose")
  @RequirePlatformPermission("platform.settings")
  @ApiConsumes("multipart/form-data")
  @ApiOperation({ summary: "Upload a platform image (LOGO, FAVICON, CATEGORY_IMAGE)" })
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MEDIA_LIMITS.maxImageBytes, files: 1 } }))
  upload(@CurrentActor() actor: Actor, @Param("purpose") purpose: string, @UploadedFile() file: { originalname: string; buffer: Buffer; size: number; mimetype?: string } | undefined, @RequestId() rid: string | null): Promise<PlatformAssetDto> {
    return this.assets.upload(actor.userId, purpose, file, rid);
  }

  @Get("system/health")
  @RequirePlatformPermission("platform.system")
  @ApiOperation({ summary: "Measured health of this instance: database, engine, realtime, outbox, jobs, email" })
  health(): Promise<SystemHealthDto> {
    return this.system.health();
  }

  @Get("system/broadcasts")
  @RequirePlatformPermission("platform.system")
  @ApiOperation({ summary: "Broadcast service: configuration state, connection test (?test=1), active broadcasts, history and measured usage per house" })
  broadcasts(@Query("test") test?: string): Promise<AdminBroadcastsDto> {
    return this.system.broadcasts(test === "1");
  }

  @Get("system/integrations")
  @RequirePlatformPermission("platform.system")
  @ApiOperation({ summary: "Integration status with safe metadata only (never secret values)" })
  integrations(): Promise<IntegrationDto[]> {
    return this.system.integrations();
  }

  @Post("system/integrations/:id/test")
  @HttpCode(200)
  @RequirePlatformPermission("platform.system")
  @ApiOperation({ summary: "Safe connection test (database ping, storage probe object, test email to yourself)" })
  test(@CurrentActor() actor: Actor, @Param("id") id: string, @RequestId() rid: string | null): Promise<IntegrationTestResultDto> {
    return this.system.test({ userId: actor.userId, email: actor.email }, id, rid);
  }

  @Get("system/email-templates")
  @RequirePlatformPermission("platform.system")
  templates() {
    return this.system.mailTemplates();
  }

  @Get("security")
  @RequirePlatformPermission("platform.users.security")
  security(): Promise<SecurityOverviewDto> {
    return this.system.security();
  }
}
