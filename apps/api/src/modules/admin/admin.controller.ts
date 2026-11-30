import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { AUCTION_PUBLICATION_STATUSES, SLUG_MAX_LENGTH, SLUG_PATTERN, SUPPORTED_CURRENCIES } from "@find/contracts";
import { Transform } from "class-transformer";
import { IsEmail, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from "class-validator";
import { HouseSlugPipe } from "../../common/params.js";
import { PageQueryDto } from "../../common/pagination.js";
import { AuditService } from "../audit/audit.service.js";
import { type Actor, CurrentActor, RequestId, SuperAdminGuard } from "../identity/guards.js";
import { IsTimeZone } from "../manage/dto.js";
import { AdminService } from "./admin.service.js";

const emptyToNull = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() || null : value);

class AdminHouseCreateDto {
  @ApiProperty() @IsString() @MaxLength(SLUG_MAX_LENGTH) @Matches(SLUG_PATTERN) slug: string;
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(160) name: string;
  @ApiProperty() @IsTimeZone() timezone: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(5000) description?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(120) city?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(/^[A-Z]{2}$/) countryCode?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(/^https:\/\/[^\s]{3,290}$/) websiteUrl?: string | null;
  @ApiPropertyOptional({ enum: SUPPORTED_CURRENCIES }) @IsOptional() @IsIn(SUPPORTED_CURRENCIES) defaultCurrency?: string;
  @ApiPropertyOptional({ enum: ["DRAFT", "PUBLISHED"] }) @IsOptional() @IsIn(["DRAFT", "PUBLISHED"]) publicationStatus?: "DRAFT" | "PUBLISHED";
}

class AdminHouseUpdateDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(SLUG_MAX_LENGTH) @Matches(SLUG_PATTERN) slug?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(160) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsTimeZone() timezone?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(5000) description?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(120) city?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(/^[A-Z]{2}$/) countryCode?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(/^https:\/\/[^\s]{3,290}$/) websiteUrl?: string | null;
  @ApiPropertyOptional({ enum: SUPPORTED_CURRENCIES }) @IsOptional() @IsIn(SUPPORTED_CURRENCIES) defaultCurrency?: string;
  @ApiPropertyOptional({ enum: ["DRAFT", "PUBLISHED"] }) @IsOptional() @IsIn(["DRAFT", "PUBLISHED"]) publicationStatus?: "DRAFT" | "PUBLISHED";
}

class SuspendDto {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(500) reason: string;
}

class OwnerInviteDto {
  @ApiProperty() @Transform(({ value }: { value: unknown }) => (typeof value === "string" ? value.trim().toLowerCase() : value)) @IsEmail() @MaxLength(254) email: string;
}

class AdminListQuery extends PageQueryDto {
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(100) q?: string;
}

class AdminAuctionsQuery extends PageQueryDto {
  @ApiPropertyOptional({ enum: AUCTION_PUBLICATION_STATUSES }) @IsOptional() @IsIn(AUCTION_PUBLICATION_STATUSES) status?: (typeof AUCTION_PUBLICATION_STATUSES)[number];
}

class AuditQuery extends PageQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(SLUG_PATTERN) house?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(/^[a-z_.]{1,80}$/) action?: string;
}

@ApiTags("platform-admin")
@Controller("admin")
@UseGuards(SuperAdminGuard)
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly audit: AuditService,
  ) {}

  @Get("houses")
  list(@Query() q: AdminListQuery) {
    return this.admin.list({ q: q.q ?? undefined, page: q.page, pageSize: q.pageSize });
  }

  @Post("houses")
  create(@CurrentActor() actor: Actor, @Body() body: AdminHouseCreateDto, @RequestId() rid: string | null) {
    return this.admin.create(actor, body, rid);
  }

  @Get("houses/:houseSlug")
  get(@Param("houseSlug", HouseSlugPipe) slug: string) {
    return this.admin.get(slug);
  }

  @Patch("houses/:houseSlug")
  update(@CurrentActor() actor: Actor, @Param("houseSlug", HouseSlugPipe) slug: string, @Body() body: AdminHouseUpdateDto, @RequestId() rid: string | null) {
    return this.admin.update(actor, slug, body, rid);
  }

  @Post("houses/:houseSlug/suspend")
  @HttpCode(200)
  suspend(@CurrentActor() actor: Actor, @Param("houseSlug", HouseSlugPipe) slug: string, @Body() body: SuspendDto, @RequestId() rid: string | null) {
    return this.admin.setStatus(actor, slug, "SUSPENDED", body.reason, rid);
  }

  @Post("houses/:houseSlug/activate")
  @HttpCode(200)
  activate(@CurrentActor() actor: Actor, @Param("houseSlug", HouseSlugPipe) slug: string, @RequestId() rid: string | null) {
    return this.admin.setStatus(actor, slug, "ACTIVE", null, rid);
  }

  @Post("houses/:houseSlug/owner-invitations")
  inviteOwner(@CurrentActor() actor: Actor, @Param("houseSlug", HouseSlugPipe) slug: string, @Body() body: OwnerInviteDto, @RequestId() rid: string | null) {
    return this.admin.inviteOwner(actor, slug, body.email, rid);
  }

  @Get("houses/:houseSlug/members")
  members(@Param("houseSlug", HouseSlugPipe) slug: string) {
    return this.admin.members(slug);
  }

  @Get("houses/:houseSlug/auctions")
  auctions(@Param("houseSlug", HouseSlugPipe) slug: string, @Query() q: AdminAuctionsQuery) {
    return this.admin.auctions(slug, q);
  }

  @Get("audit")
  async auditLog(@Query() q: AuditQuery) {
    const house = q.house ? await this.admin.get(q.house) : null;
    return this.audit.list({ houseId: house?.id, action: q.action }, q.page, q.pageSize);
  }
}
