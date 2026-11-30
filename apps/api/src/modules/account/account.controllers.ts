import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import {
  FAVORITE_WHEN,
  INQUIRY_STATUSES,
  NOTIFICATION_GROUPS,
  SLUG_MAX_LENGTH,
  SLUG_PATTERN,
  type AccountOverviewDto,
  type FavoriteDto,
  type FavoriteMergeResultDto,
  type FavoriteWhen,
  type FollowedHouseDto,
  type InquiryStatus,
  type LotInquiryCreatedDto,
  type ManageInquiryDto,
  type ManagementTasksDto,
  type MyBidDto,
  type MyWinDto,
  type NotificationCountDto,
  type NotificationDto,
  type NotificationPreferencesDto,
  type NotificationType,
  type PageDto,
  type ReminderStateDto,
  type SavedSearchCriteria,
  type SavedSearchDto,
} from "@find/contracts";
import { Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsObject, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateNested } from "class-validator";
import { PageQueryDto } from "../../common/pagination.js";
import { AuctionSlugPipe, HouseSlugPipe, LotNumberPipe } from "../../common/params.js";
import { type Actor, AuthGuard, CurrentActor, CurrentHouse, type HouseContext, HouseAccessGuard, RequestId, RequirePermission } from "../identity/guards.js";
import { AccountService } from "./account.service.js";
import { InquiriesService } from "./inquiries.service.js";
import { NotificationsService } from "./notifications.service.js";

class LotRefDto {
  @ApiProperty() @IsString() @MaxLength(SLUG_MAX_LENGTH) @Matches(SLUG_PATTERN) houseSlug: string;
  @ApiProperty() @IsString() @MaxLength(SLUG_MAX_LENGTH) @Matches(SLUG_PATTERN) auctionSlug: string;
  @ApiProperty() @IsString() @MaxLength(8) lotNumber: string;
}

class MergeFavoritesDto {
  @ApiProperty({ type: [LotRefDto] })
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => LotRefDto)
  items: LotRefDto[];
}

class FavoritesQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: FAVORITE_WHEN, default: "all" }) @IsOptional() @IsIn(FAVORITE_WHEN) when: FavoriteWhen = "all";
}

class FavoriteKeysQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(SLUG_PATTERN) house?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(SLUG_PATTERN) auction?: string;
}

class FollowDto {
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() notifyNewAuctions?: boolean;
}

class CriteriaDto implements SavedSearchCriteria {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(SLUG_PATTERN) category?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(SLUG_PATTERN) house?: string;
  @ApiPropertyOptional({ enum: ["upcoming", "live", "past"] }) @IsOptional() @IsIn(["upcoming", "live", "past"]) when?: "upcoming" | "live" | "past";
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(/^\d{1,13}$/) minPrice?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(/^\d{1,13}$/) maxPrice?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(/^[A-Z]{3}$/) currency?: string;
}

class CreateSearchDto {
  @ApiProperty({ maxLength: 120 }) @IsString() @MinLength(1) @MaxLength(120) name: string;
  @ApiProperty({ type: CriteriaDto }) @IsObject() @ValidateNested() @Type(() => CriteriaDto) criteria: CriteriaDto;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() alertsEnabled?: boolean;
}

class UpdateSearchDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(1) @MaxLength(120) name?: string;
  @ApiPropertyOptional({ type: CriteriaDto }) @IsOptional() @IsObject() @ValidateNested() @Type(() => CriteriaDto) criteria?: CriteriaDto;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() alertsEnabled?: boolean;
}

const GROUPS = Object.keys(NOTIFICATION_GROUPS) as (keyof typeof NOTIFICATION_GROUPS)[];
class NotificationsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: GROUPS }) @IsOptional() @IsIn(GROUPS) group?: keyof typeof NOTIFICATION_GROUPS;
  @ApiPropertyOptional() @IsOptional() @IsIn(["1", "true"]) unread?: string;
}

class PreferencesDto {
  @ApiPropertyOptional({ description: "Per notification type: { inApp?: boolean, email?: boolean }" }) @IsOptional() @IsObject() types?: Partial<Record<NotificationType, { inApp?: boolean; email?: boolean }>>;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() liveSounds?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() marketing?: boolean;
}

class ReminderDto {
  @ApiProperty() @IsBoolean() on: boolean;
}

class InquiryDto {
  @ApiProperty({ minLength: 5, maxLength: 2000 }) @IsString() @MinLength(5) @MaxLength(2000) message: string;
}

class InquiryListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: INQUIRY_STATUSES }) @IsOptional() @IsIn(INQUIRY_STATUSES) status?: InquiryStatus;
}

class RespondInquiryDto {
  @ApiProperty({ enum: ["ANSWERED", "CLOSED"] }) @IsIn(["ANSWERED", "CLOSED"]) status: "ANSWERED" | "CLOSED";
  @ApiPropertyOptional({ maxLength: 4000 }) @IsOptional() @IsString() @MaxLength(4000) reply?: string;
}

/** The signed-in buyer's own account data (Phase 04.6). Never another user's. */
@ApiTags("account")
@Controller("me")
@UseGuards(AuthGuard)
export class AccountController {
  constructor(
    private readonly account: AccountService,
    private readonly notifications: NotificationsService,
  ) {}

  @Get("overview")
  @ApiOperation({ summary: "Counters for the personal account overview" })
  overview(@CurrentActor() a: Actor): Promise<AccountOverviewDto> {
    return this.account.overview(a.userId);
  }

  @Get("management-tasks")
  @ApiOperation({ summary: "Open tasks per workspace for the management entry page (own memberships only)" })
  tasks(@CurrentActor() a: Actor): Promise<ManagementTasksDto> {
    return this.account.managementTasks(a.userId, a.platformRole);
  }

  /* favourites */
  @Get("favorites")
  @ApiOperation({ summary: "Favourite lots (public lots only), with status and result" })
  favorites(@CurrentActor() a: Actor, @Query() q: FavoritesQueryDto): Promise<PageDto<FavoriteDto>> {
    return this.account.favorites(a.userId, q);
  }

  @Get("favorites/keys")
  @ApiOperation({ summary: "Keys (house/auction/lot) of favourite lots, optionally within one auction" })
  async favoriteKeys(@CurrentActor() a: Actor, @Query() q: FavoriteKeysQueryDto): Promise<{ keys: string[] }> {
    return { keys: await this.account.favoriteKeys(a.userId, q.house && q.auction ? { houseSlug: q.house, auctionSlug: q.auction } : undefined) };
  }

  @Post("favorites")
  @HttpCode(200)
  @ApiOperation({ summary: "Add a favourite (idempotent)" })
  addFavorite(@CurrentActor() a: Actor, @Body() body: LotRefDto): Promise<{ key: string; created: boolean }> {
    return this.account.addFavorite(a.userId, body);
  }

  @Post("favorites/remove")
  @HttpCode(204)
  @ApiOperation({ summary: "Remove a favourite (idempotent)" })
  async removeFavorite(@CurrentActor() a: Actor, @Body() body: LotRefDto): Promise<void> {
    await this.account.removeFavorite(a.userId, body);
  }

  @Post("favorites/merge")
  @HttpCode(200)
  @ApiOperation({ summary: "Merge device-local (guest) favourites into the account; no duplicates" })
  merge(@CurrentActor() a: Actor, @Body() body: MergeFavoritesDto): Promise<FavoriteMergeResultDto> {
    return this.account.mergeFavorites(a.userId, body.items);
  }

  /* followed houses */
  @Get("following")
  following(@CurrentActor() a: Actor): Promise<FollowedHouseDto[]> {
    return this.account.following(a.userId);
  }

  @Get("following/:houseSlug")
  async isFollowing(@CurrentActor() a: Actor, @Param("houseSlug", HouseSlugPipe) h: string): Promise<{ following: boolean }> {
    return { following: await this.account.isFollowing(a.userId, h) };
  }

  @Put("following/:houseSlug")
  @HttpCode(204)
  async follow(@CurrentActor() a: Actor, @Param("houseSlug", HouseSlugPipe) h: string, @Body() body: FollowDto): Promise<void> {
    await this.account.follow(a.userId, h, body.notifyNewAuctions ?? true);
  }

  @Delete("following/:houseSlug")
  @HttpCode(204)
  async unfollow(@CurrentActor() a: Actor, @Param("houseSlug", HouseSlugPipe) h: string): Promise<void> {
    await this.account.unfollow(a.userId, h);
  }

  /* saved searches */
  @Get("saved-searches")
  searches(@CurrentActor() a: Actor): Promise<SavedSearchDto[]> {
    return this.account.searches(a.userId);
  }

  @Post("saved-searches")
  createSearch(@CurrentActor() a: Actor, @Body() body: CreateSearchDto): Promise<SavedSearchDto> {
    return this.account.createSearch(a.userId, body);
  }

  @Patch("saved-searches/:id")
  updateSearch(@CurrentActor() a: Actor, @Param("id", new ParseUUIDPipe()) id: string, @Body() body: UpdateSearchDto): Promise<SavedSearchDto> {
    return this.account.updateSearch(a.userId, id, body);
  }

  @Delete("saved-searches/:id")
  @HttpCode(204)
  async deleteSearch(@CurrentActor() a: Actor, @Param("id", new ParseUUIDPipe()) id: string): Promise<void> {
    await this.account.deleteSearch(a.userId, id);
  }

  /* reminders */
  @Get("reminders/:houseSlug/:auctionSlug")
  reminder(@CurrentActor() a: Actor, @Param("houseSlug", HouseSlugPipe) h: string, @Param("auctionSlug", AuctionSlugPipe) s: string): Promise<ReminderStateDto> {
    return this.account.reminder(a.userId, h, s, null);
  }

  @Put("reminders/:houseSlug/:auctionSlug")
  setReminder(@CurrentActor() a: Actor, @Param("houseSlug", HouseSlugPipe) h: string, @Param("auctionSlug", AuctionSlugPipe) s: string, @Body() body: ReminderDto): Promise<ReminderStateDto> {
    return this.account.reminder(a.userId, h, s, body.on);
  }

  /* bids & wins */
  @Get("bids")
  @ApiOperation({ summary: "Lots I bid on: my bids, my active maximum, leading / outbid / result (engine data)" })
  bids(@CurrentActor() a: Actor, @Query() q: PageQueryDto): Promise<PageDto<MyBidDto>> {
    return this.account.myBids(a.userId, q);
  }

  @Get("wins")
  @ApiOperation({ summary: "Lots I won (authoritative engine awards)" })
  wins(@CurrentActor() a: Actor, @Query() q: PageQueryDto): Promise<PageDto<MyWinDto>> {
    return this.account.myWins(a.userId, q);
  }

  /* notifications */
  @Get("notifications")
  list(@CurrentActor() a: Actor, @Query() q: NotificationsQueryDto): Promise<PageDto<NotificationDto>> {
    return this.notifications.list(a.userId, { page: q.page, pageSize: q.pageSize, group: q.group, unread: !!q.unread });
  }

  @Get("notifications/count")
  async count(@CurrentActor() a: Actor): Promise<NotificationCountDto> {
    return { unread: await this.notifications.unreadCount(a.userId) };
  }

  @Post("notifications/:id/read")
  @HttpCode(204)
  async read(@CurrentActor() a: Actor, @Param("id", new ParseUUIDPipe()) id: string): Promise<void> {
    await this.notifications.markRead(a.userId, id);
  }

  @Post("notifications/read-all")
  @HttpCode(200)
  async readAll(@CurrentActor() a: Actor): Promise<{ updated: number }> {
    return { updated: await this.notifications.markAllRead(a.userId) };
  }

  @Get("notification-preferences")
  prefs(@CurrentActor() a: Actor): Promise<NotificationPreferencesDto> {
    return this.notifications.preferences(a.userId);
  }

  @Put("notification-preferences")
  setPrefs(@CurrentActor() a: Actor, @Body() body: PreferencesDto): Promise<NotificationPreferencesDto> {
    return this.notifications.updatePreferences(a.userId, body);
  }
}

/** Buyer question about a public lot (authenticated, rate-limited). */
@ApiTags("catalog")
@Controller("houses/:houseSlug/auctions/:auctionSlug/lots/:lotNumber/inquiries")
@UseGuards(AuthGuard)
export class LotInquiryController {
  constructor(private readonly inquiries: InquiriesService) {}

  @Post()
  @ApiOperation({ summary: "Ask the auction house a question about this lot" })
  ask(
    @CurrentActor() a: Actor,
    @Param("houseSlug", HouseSlugPipe) houseSlug: string,
    @Param("auctionSlug", AuctionSlugPipe) auctionSlug: string,
    @Param("lotNumber", LotNumberPipe) lotNumber: string,
    @Body() body: InquiryDto,
    @RequestId() requestId: string | null,
  ): Promise<LotInquiryCreatedDto> {
    return this.inquiries.ask(a.userId, { houseSlug, auctionSlug, lotNumber }, body.message, requestId);
  }
}

/** House workspace: buyer questions (tenant-scoped). */
@ApiTags("manage")
@Controller("manage/houses/:houseSlug/inquiries")
@UseGuards(HouseAccessGuard)
export class ManageInquiriesController {
  constructor(private readonly inquiries: InquiriesService) {}

  @Get()
  @RequirePermission("bidders.view")
  list(@CurrentHouse() h: HouseContext, @Query() q: InquiryListQueryDto): Promise<PageDto<ManageInquiryDto>> {
    return this.inquiries.list(h.id, q);
  }

  @Patch(":id")
  @HttpCode(204)
  @RequirePermission("bidders.review")
  async respond(@CurrentHouse() h: HouseContext, @CurrentActor() a: Actor, @Param("id", new ParseUUIDPipe()) id: string, @Body() body: RespondInquiryDto, @RequestId() requestId: string | null): Promise<void> {
    await this.inquiries.respond(h.id, a.userId, id, body, requestId);
  }
}
