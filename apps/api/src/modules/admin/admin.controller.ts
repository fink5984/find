import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, Post, Patch, type PipeTransform, Query, UploadedFile, UseGuards, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiConsumes, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { AUCTION_PUBLICATION_STATUSES, AUCTION_RUN_STATES, MEDIA_LIMITS, SLUG_MAX_LENGTH, SLUG_PATTERN, SUPPORTED_CURRENCIES, type AdminAuctionRowDto, type AdminOverviewDto, type AuditEventDto, type LiveAuctionRowDto, type ManageHouseDto, type PageDto } from "@find/contracts";
import { Transform } from "class-transformer";
import { IsEmail, IsIn, IsISO8601, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from "class-validator";
import { notFound } from "../../common/errors.js";
import { HouseSlugPipe } from "../../common/params.js";
import { PageQueryDto } from "../../common/pagination.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { type Actor, CurrentActor, PlatformPermissionGuard, RequestId, RequirePlatformPermission } from "../identity/guards.js";
import { IsTimeZone } from "../manage/dto.js";
import { ReportsService } from "../manage/reports.service.js";
import { HouseProfileService } from "../tenancy/house-profile.service.js";
import { AdminService } from "./admin.service.js";
import { OverviewService } from "./overview.service.js";

const emptyToNull = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() || null : value);
const PHONE = /^\+?[0-9][0-9 ()-]{5,38}$/;

class AdminHouseProfileFields {
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(5000) description?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(120) city?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(/^[A-Z]{2}$/) countryCode?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(/^https:\/\/[^\s]{3,290}$/) websiteUrl?: string | null;
  @ApiPropertyOptional({ enum: SUPPORTED_CURRENCIES }) @IsOptional() @IsIn(SUPPORTED_CURRENCIES) defaultCurrency?: string;
  @ApiPropertyOptional({ enum: ["DRAFT", "PUBLISHED"] }) @IsOptional() @IsIn(["DRAFT", "PUBLISHED"]) publicationStatus?: "DRAFT" | "PUBLISHED";
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(200) addressLine?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(/^[A-Za-z0-9 -]{2,20}$/) postalCode?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsEmail() @MaxLength(254) contactEmail?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(PHONE) contactPhone?: string | null;
}

class AdminHouseCreateDto extends AdminHouseProfileFields {
  @ApiProperty() @IsString() @MaxLength(SLUG_MAX_LENGTH) @Matches(SLUG_PATTERN) slug: string;
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(160) name: string;
  @ApiPropertyOptional({ description: "Defaults to the platform default timezone" }) @IsOptional() @IsTimeZone() timezone?: string;
}

class AdminHouseUpdateDto extends AdminHouseProfileFields {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(160) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsTimeZone() timezone?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsUUID() logoAssetId?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsUUID() coverAssetId?: string | null;
}

class SuspendDto {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(500) reason: string;
}

class OwnerInviteDto {
  @ApiProperty() @Transform(({ value }: { value: unknown }) => (typeof value === "string" ? value.trim().toLowerCase() : value)) @IsEmail() @MaxLength(254) email: string;
}

class AdminListQuery extends PageQueryDto {
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional({ enum: ["ACTIVE", "SUSPENDED"] }) @IsOptional() @IsIn(["ACTIVE", "SUSPENDED"]) status?: "ACTIVE" | "SUSPENDED";
  @ApiPropertyOptional({ enum: ["OPERATIONAL", "HISTORICAL"] }) @IsOptional() @IsIn(["OPERATIONAL", "HISTORICAL"]) kind?: "OPERATIONAL" | "HISTORICAL";
}

class AdminAuctionsQuery extends PageQueryDto {
  @ApiPropertyOptional({ enum: AUCTION_PUBLICATION_STATUSES }) @IsOptional() @IsIn(AUCTION_PUBLICATION_STATUSES) status?: (typeof AUCTION_PUBLICATION_STATUSES)[number];
}

class PlatformAuctionsQuery extends AdminAuctionsQuery {
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional({ enum: AUCTION_RUN_STATES }) @IsOptional() @IsIn(AUCTION_RUN_STATES) runState?: (typeof AUCTION_RUN_STATES)[number];
  @ApiPropertyOptional({ enum: ["OPERATIONAL", "HISTORICAL"] }) @IsOptional() @IsIn(["OPERATIONAL", "HISTORICAL"]) kind?: "OPERATIONAL" | "HISTORICAL";
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(SLUG_PATTERN) house?: string;
}

class AuditQuery extends PageQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(SLUG_PATTERN) house?: string;
  @ApiPropertyOptional({ description: "Action prefix, e.g. 'settings.' or 'users.'" }) @IsOptional() @IsString() @Matches(/^[a-z_.]{1,80}$/) action?: string;
  @ApiPropertyOptional({ description: "Actor email (exact)" }) @IsOptional() @Transform(({ value }: { value: unknown }) => (typeof value === "string" ? value.trim().toLowerCase() || undefined : value)) @IsEmail() actor?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(/^[a-z_]{1,40}$/) targetType?: string;
  @ApiPropertyOptional({ description: "ISO date-time, inclusive" }) @IsOptional() @IsISO8601() from?: string;
  @ApiPropertyOptional({ description: "ISO date-time, exclusive" }) @IsOptional() @IsISO8601() to?: string;
  @ApiPropertyOptional({ description: "Only platform administration actions" }) @IsOptional() @IsIn(["true", "false"]) adminOnly?: "true" | "false";
}

type UploadedImage = { originalname: string; buffer: Buffer; size: number; mimetype?: string } | undefined;

@Injectable()
class ImageKindPipe implements PipeTransform<string, "logo" | "cover"> {
  transform(value: string): "logo" | "cover" {
    if (value !== "logo" && value !== "cover") throw notFound("Route");
    return value;
  }
}

@ApiTags("platform-admin")
@Controller("admin")
@UseGuards(PlatformPermissionGuard)
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly audit: AuditService,
    private readonly overviewService: OverviewService,
    private readonly reports: ReportsService,
    private readonly profiles: HouseProfileService,
    private readonly prisma: PrismaService,
  ) {}

  @Get("overview")
  @RequirePlatformPermission("platform.view")
  @ApiOperation({ summary: "Platform dashboard (real aggregates; historical results separate from FIND operational results)" })
  overview(): Promise<AdminOverviewDto> {
    return this.overviewService.overview();
  }

  /* ---------------- houses ---------------- */

  @Get("houses")
  @RequirePlatformPermission("platform.view")
  list(@Query() q: AdminListQuery) {
    return this.admin.list({ q: q.q ?? undefined, status: q.status, kind: q.kind, page: q.page, pageSize: q.pageSize });
  }

  @Post("houses")
  @RequirePlatformPermission("platform.houses")
  create(@CurrentActor() actor: Actor, @Body() body: AdminHouseCreateDto, @RequestId() rid: string | null) {
    return this.admin.create(actor, body, rid);
  }

  @Get("houses/:houseSlug")
  @RequirePlatformPermission("platform.view")
  get(@Param("houseSlug", HouseSlugPipe) slug: string) {
    return this.admin.get(slug);
  }

  @Patch("houses/:houseSlug")
  @RequirePlatformPermission("platform.houses")
  update(@CurrentActor() actor: Actor, @Param("houseSlug", HouseSlugPipe) slug: string, @Body() body: AdminHouseUpdateDto, @RequestId() rid: string | null) {
    return this.admin.update(actor, slug, body, rid);
  }

  @Post("houses/:houseSlug/images/:kind")
  @HttpCode(200)
  @RequirePlatformPermission("platform.houses")
  @ApiConsumes("multipart/form-data")
  @ApiOperation({ summary: "Upload and set a house logo or cover (kind = logo | cover)" })
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MEDIA_LIMITS.maxImageBytes, files: 1 } }))
  async uploadImage(@CurrentActor() actor: Actor, @Param("houseSlug", HouseSlugPipe) slug: string, @Param("kind", ImageKindPipe) kind: "logo" | "cover", @UploadedFile() file: UploadedImage, @RequestId() rid: string | null): Promise<ManageHouseDto> {
    return this.profiles.uploadImage(await this.admin.idOf(slug), kind, file, actor.userId, rid, "admin.house");
  }

  @Delete("houses/:houseSlug/images/:kind")
  @RequirePlatformPermission("platform.houses")
  async clearImage(@CurrentActor() actor: Actor, @Param("houseSlug", HouseSlugPipe) slug: string, @Param("kind", ImageKindPipe) kind: "logo" | "cover", @RequestId() rid: string | null): Promise<ManageHouseDto> {
    return this.profiles.clearImage(await this.admin.idOf(slug), kind, actor.userId, rid, "admin.house");
  }

  @Post("houses/:houseSlug/suspend")
  @HttpCode(200)
  @RequirePlatformPermission("platform.houses")
  suspend(@CurrentActor() actor: Actor, @Param("houseSlug", HouseSlugPipe) slug: string, @Body() body: SuspendDto, @RequestId() rid: string | null) {
    return this.admin.setStatus(actor, slug, "SUSPENDED", body.reason, rid);
  }

  @Post("houses/:houseSlug/activate")
  @HttpCode(200)
  @RequirePlatformPermission("platform.houses")
  activate(@CurrentActor() actor: Actor, @Param("houseSlug", HouseSlugPipe) slug: string, @RequestId() rid: string | null) {
    return this.admin.setStatus(actor, slug, "ACTIVE", null, rid);
  }

  @Post("houses/:houseSlug/owner-invitations")
  @RequirePlatformPermission("platform.houses")
  inviteOwner(@CurrentActor() actor: Actor, @Param("houseSlug", HouseSlugPipe) slug: string, @Body() body: OwnerInviteDto, @RequestId() rid: string | null) {
    return this.admin.inviteOwner(actor, slug, body.email, rid);
  }

  @Get("houses/:houseSlug/members")
  @RequirePlatformPermission("platform.view")
  members(@Param("houseSlug", HouseSlugPipe) slug: string) {
    return this.admin.members(slug);
  }

  @Get("houses/:houseSlug/auctions")
  @RequirePlatformPermission("platform.view")
  auctions(@Param("houseSlug", HouseSlugPipe) slug: string, @Query() q: AdminAuctionsQuery) {
    return this.admin.auctions(slug, q);
  }

  @Get("houses/:houseSlug/history")
  @RequirePlatformPermission("platform.audit")
  @ApiOperation({ summary: "Audit history of one house (administrative and house actions)" })
  async houseHistory(@Param("houseSlug", HouseSlugPipe) slug: string, @Query() q: AuditQuery): Promise<PageDto<AuditEventDto>> {
    const houseId = await this.admin.idOf(slug);
    return this.audit.list({ houseId, action: q.action }, q.page, q.pageSize);
  }

  /* ---------------- auctions (platform-wide, read-only) ---------------- */

  @Get("auctions")
  @RequirePlatformPermission("platform.view")
  @ApiOperation({ summary: "All auctions across houses (simulator sandboxes excluded); historical ones flagged" })
  platformAuctions(@Query() q: PlatformAuctionsQuery): Promise<PageDto<AdminAuctionRowDto>> {
    return this.reports.platformAuctions({ q: q.q ?? undefined, status: q.status, runState: q.runState, kind: q.kind, house: q.house, page: q.page, pageSize: q.pageSize });
  }

  @Get("live")
  @RequirePlatformPermission("platform.view")
  @ApiOperation({ summary: "Auctions whose engine is running, across houses" })
  live(): Promise<LiveAuctionRowDto[]> {
    return this.reports.live(null);
  }

  /* ---------------- audit ---------------- */

  @Get("audit")
  @RequirePlatformPermission("platform.audit")
  async auditLog(@Query() q: AuditQuery): Promise<PageDto<AuditEventDto>> {
    const houseId = q.house ? await this.admin.idOf(q.house) : undefined;
    let actorUserId: string | undefined;
    if (q.actor) {
      const u = await this.prisma.client.user.findUnique({ where: { email: q.actor }, select: { id: true } });
      // Unknown actor email → empty result (never a broader query).
      actorUserId = u?.id ?? "00000000-0000-0000-0000-000000000000";
    }
    return this.audit.list(
      {
        houseId,
        action: q.action,
        actorUserId,
        targetType: q.targetType,
        from: q.from ? new Date(q.from) : undefined,
        to: q.to ? new Date(q.to) : undefined,
        actionPrefixes: q.adminOnly === "true" ? ["admin.", "settings.", "pricing.", "content.", "categories.", "users.", "system.", "platform."] : undefined,
      },
      q.page,
      q.pageSize,
    );
  }
}
