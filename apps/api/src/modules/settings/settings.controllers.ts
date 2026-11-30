import { Body, Controller, Get, Global, Header, Module, Param, Put, Query, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import {
  hasPermission,
  hasPlatformPermission,
  type PageDto,
  type PublicSiteConfigDto,
  type SettingDefinition,
  type SettingEntryDto,
  type SettingHistoryDto,
  type SettingValue,
  type LocaleCode,
} from "@find/contracts";
import { Type } from "class-transformer";
import { Allow, ArrayMaxSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, Matches, MaxLength, Min, ValidateNested } from "class-validator";
import { notFound } from "../../common/errors.js";
import { PageQueryDto } from "../../common/pagination.js";
import { HouseSlugPipe } from "../../common/params.js";
import { PrismaService } from "../../database/prisma.service.js";
import { type Actor, CurrentActor, CurrentHouse, type HouseContext, HouseAccessGuard, PlatformPermissionGuard, RequestId, RequirePermission, RequirePlatformPermission } from "../identity/guards.js";
import { MediaUrlService } from "../media/media-url.service.js";
import { SettingsService } from "./settings.service.js";

class SettingChangeBody {
  @ApiProperty({ example: "auction.buyerPremiumBps" }) @IsString() @Matches(/^[a-zA-Z0-9.]{3,80}$/) key: string;
  @ApiPropertyOptional({ description: "New value, typed by the registry (boolean, integer, string, list, money object or null)" }) @Allow() value?: SettingValue;
  @ApiPropertyOptional({ description: "Delete the stored value (back to the inherited/default value)" }) @IsOptional() @IsBoolean() reset?: boolean;
  @ApiProperty({ description: "Version last read (0 = nothing stored)" }) @IsInt() @Min(0) expectedVersion: number;
}

class SettingsUpdateBody {
  @ApiProperty({ type: [SettingChangeBody] }) @IsArray() @ArrayMaxSize(60) @ValidateNested({ each: true }) @Type(() => SettingChangeBody) changes: SettingChangeBody[];
  @ApiPropertyOptional({ maxLength: 500 }) @IsOptional() @IsString() @MaxLength(500) reason?: string | null;
}

class HistoryQuery extends PageQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(/^[a-zA-Z0-9.]{3,80}$/) key?: string;
}

const platformEditor = (actor: Actor) => (d: SettingDefinition) => d.edit.by === "PLATFORM" && hasPlatformPermission(actor.platformRole, d.edit.permission);

/* ------------------------------------------------------------------ */
/* Platform settings (super admin)                                     */
/* ------------------------------------------------------------------ */

@ApiTags("platform-admin")
@Controller("admin/settings")
@UseGuards(PlatformPermissionGuard)
export class AdminSettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  @RequirePlatformPermission("platform.view")
  @ApiOperation({ summary: "Platform settings: effective value, source, version and metadata of every registered key" })
  list(@CurrentActor() actor: Actor): Promise<SettingEntryDto[]> {
    return this.settings.platformEntries(platformEditor(actor));
  }

  @Put()
  @RequirePlatformPermission("platform.settings")
  @ApiOperation({ summary: "Change platform settings atomically (optimistic concurrency via expectedVersion; audited)" })
  async update(@CurrentActor() actor: Actor, @Body() body: SettingsUpdateBody, @RequestId() rid: string | null): Promise<SettingEntryDto[]> {
    await this.settings.update("PLATFORM", null, body, actor.userId, rid, platformEditor(actor));
    return this.settings.platformEntries(platformEditor(actor));
  }

  @Get("history")
  @RequirePlatformPermission("platform.audit")
  history(@Query() q: HistoryQuery): Promise<PageDto<SettingHistoryDto>> {
    return this.settings.history("PLATFORM", null, { key: q.key, page: q.page, pageSize: q.pageSize });
  }
}

/* ------------------------------------------------------------------ */
/* House settings as seen by the platform (limits are platform-controlled) */
/* ------------------------------------------------------------------ */

@ApiTags("platform-admin")
@Controller("admin/houses/:houseSlug/settings")
@UseGuards(PlatformPermissionGuard)
export class AdminHouseSettingsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly prisma: PrismaService,
  ) {}

  private async houseId(slug: string): Promise<string> {
    const h = await this.prisma.client.auctionHouse.findUnique({ where: { slug }, select: { id: true } });
    if (!h) throw notFound("House");
    return h.id;
  }

  @Get()
  @RequirePlatformPermission("platform.view")
  @ApiOperation({ summary: "A house's effective settings; only platform-controlled keys (limits) are editable here" })
  async list(@CurrentActor() actor: Actor, @Param("houseSlug", HouseSlugPipe) slug: string): Promise<SettingEntryDto[]> {
    return this.settings.houseEntries(await this.houseId(slug), platformEditor(actor));
  }

  @Put()
  @RequirePlatformPermission("platform.houses")
  @ApiOperation({ summary: "Change platform-controlled house settings (house limits). House-owned defaults are not editable by administrators." })
  async update(@CurrentActor() actor: Actor, @Param("houseSlug", HouseSlugPipe) slug: string, @Body() body: SettingsUpdateBody, @RequestId() rid: string | null): Promise<SettingEntryDto[]> {
    const id = await this.houseId(slug);
    await this.settings.update("HOUSE", id, body, actor.userId, rid, platformEditor(actor));
    return this.settings.houseEntries(id, platformEditor(actor));
  }

  @Get("history")
  @RequirePlatformPermission("platform.audit")
  async history(@Param("houseSlug", HouseSlugPipe) slug: string, @Query() q: HistoryQuery): Promise<PageDto<SettingHistoryDto>> {
    return this.settings.history("HOUSE", await this.houseId(slug), { key: q.key, page: q.page, pageSize: q.pageSize });
  }
}

/* ------------------------------------------------------------------ */
/* House workspace: grouped house defaults                             */
/* ------------------------------------------------------------------ */

const houseEditor = (house: HouseContext) => (d: SettingDefinition) => house.status === "ACTIVE" && d.edit.by === "HOUSE" && hasPermission(house.role, d.edit.permission);

@ApiTags("workspace")
@Controller("manage/houses/:houseSlug/config")
@UseGuards(HouseAccessGuard)
export class ManageSettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  @RequirePermission("house.view")
  @ApiOperation({ summary: "House settings with effective value and source (house / platform / default); limits are read-only" })
  list(@CurrentHouse() house: HouseContext): Promise<SettingEntryDto[]> {
    return this.settings.houseEntries(house.id, houseEditor(house));
  }

  @Put()
  @RequirePermission("house.view")
  @ApiOperation({ summary: "Change house settings; each key requires its own permission (house.settings, auction.rules, bidders.review)" })
  async update(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Body() body: SettingsUpdateBody, @RequestId() rid: string | null): Promise<SettingEntryDto[]> {
    await this.settings.update("HOUSE", house.id, body, actor.userId, rid, houseEditor(house));
    return this.settings.houseEntries(house.id, houseEditor(house));
  }

  @Get("history")
  @RequirePermission("audit.view")
  history(@CurrentHouse() house: HouseContext, @Query() q: HistoryQuery): Promise<PageDto<SettingHistoryDto>> {
    return this.settings.history("HOUSE", house.id, { key: q.key, page: q.page, pageSize: q.pageSize });
  }
}

/* ------------------------------------------------------------------ */
/* Public site configuration (safe subset, no secrets)                 */
/* ------------------------------------------------------------------ */

@ApiTags("site")
@Controller("site")
export class SiteController {
  constructor(
    private readonly settings: SettingsService,
    private readonly prisma: PrismaService,
    private readonly urls: MediaUrlService,
  ) {}

  @Get("config")
  @Header("Cache-Control", "public, max-age=15")
  @ApiOperation({ summary: "Public, non-sensitive site configuration (branding, locales, currencies, legal links, registration availability)" })
  async config(): Promise<PublicSiteConfigDto> {
    const p = await this.settings.platformEffective();
    const v = <T extends SettingValue>(k: string) => p.get(k)!.value as T;
    const assetIds = [v<string | null>("platform.logoAssetId"), v<string | null>("platform.faviconAssetId")].filter((x): x is string => Boolean(x));
    const assets = assetIds.length ? await this.prisma.client.platformAsset.findMany({ where: { id: { in: assetIds } }, select: { id: true, displayKey: true, thumbKey: true } }) : [];
    const url = (id: string | null, thumb = false) => {
      const a = id ? assets.find((x) => x.id === id) : undefined;
      return a ? this.urls.url(thumb ? a.thumbKey : a.displayKey) : null;
    };
    return {
      displayName: v("platform.displayName"),
      logoUrl: url(v("platform.logoAssetId")),
      faviconUrl: url(v("platform.faviconAssetId"), true),
      contactEmail: v("platform.contactEmail"),
      contactPhone: v("platform.contactPhone"),
      defaultLocale: v<LocaleCode>("platform.defaultLocale"),
      supportedLocales: v<LocaleCode[]>("platform.supportedLocales"),
      defaultCurrency: v("platform.defaultCurrency"),
      supportedCurrencies: v("platform.supportedCurrencies"),
      defaultTimezone: v("platform.defaultTimezone"),
      defaultPageSize: v("catalog.defaultPageSize"),
      registrationOpen: v("registration.open"),
      termsUrl: v("legal.termsUrl"),
      privacyUrl: v("legal.privacyUrl"),
    };
  }
}

@Global()
@Module({
  controllers: [AdminSettingsController, AdminHouseSettingsController, ManageSettingsController, SiteController],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
