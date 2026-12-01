import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, type PipeTransform, Post, Put, Query, Res, UploadedFile, UseGuards, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiConsumes, ApiOperation, ApiTags } from "@nestjs/swagger";
import { IMPORT_LIMITS, MEDIA_LIMITS, type HouseDashboardDto, type ImportPreviewDto, type ImportSummaryDto, type ImportUploadDto, type ManageAuctionDto, type ManageAuctionSummaryDto, type ManageHouseDto, type ManageLotDto, type PageDto, type PublicationCheckDto, type PublicationEventDto } from "@find/contracts";
import type { Response } from "express";
import { IsObject, IsOptional, IsString, Matches } from "class-validator";
import { notFound } from "../../common/errors.js";
import { ApiPropertyOptional } from "@nestjs/swagger";
import { AuctionSlugPipe } from "../../common/params.js";
import { PageQueryDto } from "../../common/pagination.js";
import { AuditService } from "../audit/audit.service.js";
import { type Actor, CurrentActor, CurrentHouse, type HouseContext, HouseAccessGuard, RequestId, RequirePermission } from "../identity/guards.js";
import { ImportService } from "../imports/import.service.js";
import { MediaService } from "../media/media.service.js";
import { ParticipationService } from "../participation/participation.service.js";
import { TeamService } from "../tenancy/team.service.js";
import { ManageAuctionsService } from "./auctions.manage.service.js";
import { DashboardService } from "./dashboard.service.js";
import {
  AttachImageDto,
  AuctionDuplicateDto,
  AuctionInputDto,
  AuctionListQueryManageDto,
  AuctionPatchDto,
  AutoMatchDto,
  BulkLotDto,
  ChangeRoleDto,
  HouseSettingsDto,
  ImportMappingDto,
  InviteDto,
  LotInputDto,
  LotListQueryDto,
  LotPatchDto,
  MediaListQueryDto,
  PublishDto,
  RegistrationDecisionDto,
  RegistrationListQueryDto,
  ReorderDto,
  TransitionNoteDto,
  UploadSlotRequestDto,
} from "./dto.js";
import { ManageLotsService } from "./lots.manage.service.js";

class ImportMappingBody extends ImportMappingDto {
  @IsObject() declare mapping: ImportMappingDto["mapping"];
}

const UUID = new ParseUUIDPipe({ version: undefined, errorHttpStatusCode: 404 });

class ActivityQuery extends PageQueryDto {
  @ApiPropertyOptional({ description: "Action prefix, e.g. 'settings.' or 'auction.'" }) @IsOptional() @IsString() @Matches(/^[a-z_.]{1,80}$/) action?: string;
}

type UploadedImage = { originalname: string; buffer: Buffer; size: number; mimetype?: string } | undefined;
const IMAGE_UPLOAD = FileInterceptor("file", { limits: { fileSize: MEDIA_LIMITS.maxImageBytes, files: 1 } });

/** Path segment "logo" | "cover"; anything else is an unknown route (404). */
class ImageKindPipe implements PipeTransform<string, "logo" | "cover"> {
  transform(value: string): "logo" | "cover" {
    if (value !== "logo" && value !== "cover") throw notFound("Route");
    return value;
  }
}

@ApiTags("workspace")
@Controller("manage/houses/:houseSlug")
@UseGuards(HouseAccessGuard)
export class WorkspaceController {
  constructor(
    private readonly dashboard: DashboardService,
    private readonly audit: AuditService,
  ) {}

  @Get("dashboard")
  @RequirePermission("house.view")
  @ApiOperation({ summary: "Workspace overview for the signed-in member" })
  getDashboard(@CurrentHouse() house: HouseContext): Promise<HouseDashboardDto> {
    return this.dashboard.dashboard(house);
  }

  @Get("settings")
  @RequirePermission("house.view")
  getSettings(@CurrentHouse() house: HouseContext): Promise<ManageHouseDto> {
    return this.dashboard.settings(house);
  }

  @Patch("settings")
  @RequirePermission("house.settings")
  updateSettings(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Body() body: HouseSettingsDto, @RequestId() rid: string | null): Promise<ManageHouseDto> {
    return this.dashboard.updateSettings(house, actor, body, rid);
  }

  @Post("settings/:kind")
  @HttpCode(200)
  @RequirePermission("house.settings")
  @ApiConsumes("multipart/form-data")
  @ApiOperation({ summary: "Upload and set the house logo or cover image (kind = logo | cover)" })
  @UseInterceptors(IMAGE_UPLOAD)
  uploadImage(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("kind", ImageKindPipe) kind: "logo" | "cover", @UploadedFile() file: UploadedImage, @RequestId() rid: string | null): Promise<ManageHouseDto> {
    return this.dashboard.uploadImage(house, actor, kind, file, rid);
  }

  @Delete("settings/:kind")
  @RequirePermission("house.settings")
  clearImage(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("kind", ImageKindPipe) kind: "logo" | "cover", @RequestId() rid: string | null): Promise<ManageHouseDto> {
    return this.dashboard.clearImage(house, actor, kind, rid);
  }

  @Get("audit")
  @RequirePermission("audit.view")
  getAudit(@CurrentHouse() house: HouseContext, @Query() q: ActivityQuery) {
    return this.audit.list({ houseId: house.id, action: q.action }, q.page, q.pageSize);
  }
}

@ApiTags("workspace")
@Controller("manage/houses/:houseSlug/auctions")
@UseGuards(HouseAccessGuard)
export class ManageAuctionsController {
  constructor(private readonly auctions: ManageAuctionsService) {}

  @Get()
  @RequirePermission("catalog.view")
  list(@CurrentHouse() house: HouseContext, @Query() q: AuctionListQueryManageDto): Promise<PageDto<ManageAuctionSummaryDto>> {
    return this.auctions.list(house, q);
  }

  @Post()
  @RequirePermission("auction.edit")
  create(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Body() body: AuctionInputDto, @RequestId() rid: string | null): Promise<ManageAuctionDto> {
    return this.auctions.create(house, actor, body, rid);
  }

  @Get(":auctionSlug")
  @RequirePermission("catalog.view")
  get(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) slug: string): Promise<ManageAuctionDto> {
    return this.auctions.get(house, slug);
  }

  @Patch(":auctionSlug")
  @RequirePermission("auction.edit")
  update(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) slug: string, @Body() body: AuctionPatchDto, @RequestId() rid: string | null): Promise<ManageAuctionDto> {
    return this.auctions.update(house, actor, slug, body, rid);
  }

  @Delete(":auctionSlug")
  @HttpCode(204)
  @RequirePermission("auction.edit")
  async remove(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) slug: string, @RequestId() rid: string | null): Promise<void> {
    await this.auctions.remove(house, actor, slug, rid);
  }

  /** Phase 04.7: new DRAFT sale from an existing one (chosen parts only; never bids or results). */
  @Post(":auctionSlug/duplicate")
  @RequirePermission("auction.edit")
  duplicate(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) slug: string, @Body() body: AuctionDuplicateDto, @RequestId() rid: string | null): Promise<ManageAuctionDto> {
    return this.auctions.duplicate(house, actor, slug, body, rid);
  }
  @Get(":auctionSlug/publication-check")
  @RequirePermission("catalog.view")
  check(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) slug: string): Promise<PublicationCheckDto> {
    return this.auctions.check(house, slug);
  }

  @Post(":auctionSlug/publish")
  @HttpCode(200)
  @RequirePermission("auction.publish")
  @ApiOperation({ summary: "Publish now or schedule (publishAt). Requires confirm=true and a passing publication check." })
  publish(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) slug: string, @Body() body: PublishDto, @RequestId() rid: string | null): Promise<ManageAuctionDto> {
    return this.auctions.publish(house, actor, slug, body, rid);
  }

  @Post(":auctionSlug/unpublish")
  @HttpCode(200)
  @RequirePermission("auction.publish")
  unpublish(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) slug: string, @Body() body: TransitionNoteDto, @RequestId() rid: string | null): Promise<ManageAuctionDto> {
    return this.auctions.transition(house, actor, slug, "DRAFT", body.note ?? null, rid);
  }

  @Post(":auctionSlug/cancel")
  @HttpCode(200)
  @RequirePermission("auction.publish")
  cancel(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) slug: string, @Body() body: TransitionNoteDto, @RequestId() rid: string | null): Promise<ManageAuctionDto> {
    return this.auctions.transition(house, actor, slug, "CANCELLED", body.note ?? null, rid);
  }

  @Post(":auctionSlug/archive")
  @HttpCode(200)
  @RequirePermission("auction.publish")
  archive(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) slug: string, @Body() body: TransitionNoteDto, @RequestId() rid: string | null): Promise<ManageAuctionDto> {
    return this.auctions.transition(house, actor, slug, "ARCHIVED", body.note ?? null, rid);
  }

  @Get(":auctionSlug/publication-history")
  @RequirePermission("catalog.view")
  history(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) slug: string): Promise<PublicationEventDto[]> {
    return this.auctions.history(house, slug);
  }

  @Get(":auctionSlug/preview")
  @RequirePermission("catalog.view")
  @ApiOperation({ summary: "Private preview rendered through the public contract (no confidential fields)" })
  preview(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) slug: string) {
    return this.auctions.preview(house, slug);
  }
}

@ApiTags("workspace")
@Controller("manage/houses/:houseSlug/auctions/:auctionSlug/lots")
@UseGuards(HouseAccessGuard)
export class ManageLotsController {
  constructor(private readonly lots: ManageLotsService) {}

  @Get()
  @RequirePermission("catalog.view")
  list(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) a: string, @Query() q: LotListQueryDto): Promise<PageDto<ManageLotDto>> {
    return this.lots.list(house, a, q);
  }

  @Post()
  @RequirePermission("catalog.edit")
  create(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: LotInputDto, @RequestId() rid: string | null): Promise<ManageLotDto> {
    return this.lots.create(house, actor, a, body, rid);
  }

  @Post("bulk")
  @HttpCode(200)
  @RequirePermission("catalog.edit")
  bulk(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: BulkLotDto, @RequestId() rid: string | null) {
    return this.lots.bulk(house, actor, a, body, rid);
  }

  @Put("order")
  @HttpCode(204)
  @RequirePermission("catalog.edit")
  async reorder(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Body() body: ReorderDto, @RequestId() rid: string | null): Promise<void> {
    await this.lots.reorder(house, actor, a, body.ids, rid);
  }

  @Get(":lotId")
  @RequirePermission("catalog.view")
  get(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) a: string, @Param("lotId", UUID) id: string): Promise<ManageLotDto> {
    return this.lots.get(house, a, id);
  }

  @Patch(":lotId")
  @RequirePermission("catalog.edit")
  update(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Param("lotId", UUID) id: string, @Body() body: LotPatchDto, @RequestId() rid: string | null): Promise<ManageLotDto> {
    return this.lots.update(house, actor, a, id, body, rid);
  }

  @Delete(":lotId")
  @HttpCode(204)
  @RequirePermission("catalog.edit")
  async remove(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Param("lotId", UUID) id: string, @RequestId() rid: string | null): Promise<void> {
    await this.lots.remove(house, actor, a, id, rid);
  }

  @Post(":lotId/duplicate")
  @RequirePermission("catalog.edit")
  duplicate(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Param("lotId", UUID) id: string, @RequestId() rid: string | null): Promise<ManageLotDto> {
    return this.lots.duplicate(house, actor, a, id, rid);
  }

  @Post(":lotId/images")
  @RequirePermission("catalog.edit")
  attach(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Param("lotId", UUID) id: string, @Body() body: AttachImageDto, @RequestId() rid: string | null): Promise<ManageLotDto> {
    return this.lots.attachImage(house, actor, a, id, body.assetId, rid);
  }

  @Delete(":lotId/images/:imageId")
  @RequirePermission("catalog.edit")
  detach(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Param("lotId", UUID) id: string, @Param("imageId", UUID) imageId: string, @RequestId() rid: string | null): Promise<ManageLotDto> {
    return this.lots.detachImage(house, actor, a, id, imageId, rid);
  }

  @Put(":lotId/images/order")
  @RequirePermission("catalog.edit")
  reorderImages(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) a: string, @Param("lotId", UUID) id: string, @Body() body: ReorderDto, @RequestId() rid: string | null): Promise<ManageLotDto> {
    return this.lots.reorderImages(house, actor, a, id, body.ids, rid);
  }
}

@ApiTags("workspace")
@Controller("manage/houses/:houseSlug")
@UseGuards(HouseAccessGuard)
export class ManageMediaController {
  constructor(
    private readonly media: MediaService,
    private readonly auctions: ManageAuctionsService,
  ) {}

  @Get("media")
  @RequirePermission("catalog.view")
  list(@CurrentHouse() house: HouseContext, @Query() q: MediaListQueryDto) {
    return this.media.list(house, { unattached: q.unattached === "true", status: q.status, page: q.page, pageSize: q.pageSize });
  }

  @Post("media/uploads")
  @RequirePermission("media.upload")
  @ApiOperation({ summary: "Request a direct-upload slot (pre-signed PUT URL). Files go straight to private storage." })
  slot(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Body() body: UploadSlotRequestDto) {
    return this.media.createSlot(house, actor, body);
  }

  @Post("media/:assetId/complete")
  @HttpCode(200)
  @RequirePermission("media.upload")
  complete(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("assetId", UUID) id: string, @RequestId() rid: string | null) {
    return this.media.complete(house, actor, id, rid);
  }

  @Post("media/:assetId/extract")
  @HttpCode(200)
  @RequirePermission("media.upload")
  extract(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("assetId", UUID) id: string, @RequestId() rid: string | null) {
    return this.media.extractZip(house, actor, id, rid);
  }

  @Get("media/:assetId")
  @RequirePermission("catalog.view")
  get(@CurrentHouse() house: HouseContext, @Param("assetId", UUID) id: string) {
    return this.media.get(house, id);
  }

  @Delete("media/:assetId")
  @HttpCode(204)
  @RequirePermission("media.upload")
  async remove(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("assetId", UUID) id: string, @RequestId() rid: string | null): Promise<void> {
    await this.media.remove(house, actor, id, rid);
  }

  @Post("auctions/:auctionSlug/media/auto-match")
  @HttpCode(200)
  @RequirePermission("catalog.edit")
  async autoMatch(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) slug: string, @Body() body: AutoMatchDto, @RequestId() rid: string | null) {
    const a = await this.auctions.find(house, slug);
    return this.media.autoMatch(house, actor, a.id, body.assetIds, rid);
  }
}

@ApiTags("workspace")
@Controller("manage/houses/:houseSlug")
@UseGuards(HouseAccessGuard)
export class ManageImportsController {
  constructor(private readonly imports: ImportService) {}

  @Get("imports/template.xlsx")
  @RequirePermission("catalog.import")
  async templateXlsx(@Res() res: Response): Promise<void> {
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="find-catalogue-template.xlsx"');
    res.send(await this.imports.template("xlsx"));
  }

  @Get("imports/template.csv")
  @RequirePermission("catalog.import")
  async templateCsv(@Res() res: Response): Promise<void> {
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="find-catalogue-template.csv"');
    res.send(await this.imports.template("csv"));
  }

  @Post("auctions/:auctionSlug/imports")
  @RequirePermission("catalog.import")
  @ApiConsumes("multipart/form-data")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: IMPORT_LIMITS.maxFileBytes, files: 1 } }))
  upload(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) slug: string, @UploadedFile() file: { originalname: string; buffer: Buffer; size: number } | undefined, @RequestId() rid: string | null): Promise<ImportUploadDto> {
    return this.imports.upload(house, actor, slug, file, rid);
  }

  @Put("auctions/:auctionSlug/imports/:importId/mapping")
  @RequirePermission("catalog.import")
  @ApiOperation({ summary: "Set column mapping and options; returns a full validation preview (nothing is written)" })
  map(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) slug: string, @Param("importId", UUID) id: string, @Body() body: ImportMappingBody): Promise<ImportPreviewDto> {
    return this.imports.preview(house, slug, id, body.mapping, { onDuplicate: body.onDuplicate });
  }

  @Post("auctions/:auctionSlug/imports/:importId/commit")
  @HttpCode(200)
  @RequirePermission("catalog.import")
  commit(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("auctionSlug", AuctionSlugPipe) slug: string, @Param("importId", UUID) id: string, @RequestId() rid: string | null): Promise<ImportSummaryDto> {
    return this.imports.commit(house, actor, slug, id, rid);
  }

  @Delete("auctions/:auctionSlug/imports/:importId")
  @HttpCode(204)
  @RequirePermission("catalog.import")
  async cancel(@CurrentHouse() house: HouseContext, @Param("auctionSlug", AuctionSlugPipe) slug: string, @Param("importId", UUID) id: string): Promise<void> {
    await this.imports.cancel(house, slug, id);
  }
}

@ApiTags("workspace")
@Controller("manage/houses/:houseSlug")
@UseGuards(HouseAccessGuard)
export class ManageBiddersTeamController {
  constructor(
    private readonly participation: ParticipationService,
    private readonly team: TeamService,
  ) {}

  @Get("registrations")
  @RequirePermission("bidders.view")
  registrations(@CurrentHouse() house: HouseContext, @Query() q: RegistrationListQueryDto) {
    return this.participation.list(house, q);
  }

  @Get("registrations/:id")
  @RequirePermission("bidders.view")
  registration(@CurrentHouse() house: HouseContext, @Param("id", UUID) id: string) {
    return this.participation.get(house, id);
  }

  @Post("registrations/:id/decision")
  @HttpCode(200)
  @RequirePermission("bidders.review")
  decide(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("id", UUID) id: string, @Body() body: RegistrationDecisionDto, @RequestId() rid: string | null) {
    return this.participation.decide(house, actor, id, body, rid);
  }

  @Get("team")
  @RequirePermission("team.view")
  teamList(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor) {
    return this.team.list(house, actor);
  }

  @Post("team/invitations")
  @RequirePermission("team.manage")
  invite(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Body() body: InviteDto, @RequestId() rid: string | null) {
    return this.team.inviteFromHouse(house, actor, body.email, body.role, rid);
  }

  @Delete("team/invitations/:id")
  @HttpCode(204)
  @RequirePermission("team.manage")
  async revoke(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("id", UUID) id: string, @RequestId() rid: string | null): Promise<void> {
    await this.team.revokeInvitation(house, actor, id, rid);
  }

  @Patch("team/members/:id")
  @HttpCode(204)
  @RequirePermission("team.manage")
  async role(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("id", UUID) id: string, @Body() body: ChangeRoleDto, @RequestId() rid: string | null): Promise<void> {
    await this.team.changeRole(house, actor, id, body.role, rid);
  }

  @Post("team/members/:id/suspend")
  @HttpCode(204)
  @RequirePermission("team.manage")
  async suspend(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("id", UUID) id: string, @RequestId() rid: string | null): Promise<void> {
    await this.team.setStatus(house, actor, id, "SUSPENDED", rid);
  }

  @Post("team/members/:id/reactivate")
  @HttpCode(204)
  @RequirePermission("team.manage")
  async reactivate(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("id", UUID) id: string, @RequestId() rid: string | null): Promise<void> {
    await this.team.setStatus(house, actor, id, "ACTIVE", rid);
  }

  @Delete("team/members/:id")
  @HttpCode(204)
  @RequirePermission("team.manage")
  async removeMember(@CurrentHouse() house: HouseContext, @CurrentActor() actor: Actor, @Param("id", UUID) id: string, @RequestId() rid: string | null): Promise<void> {
    await this.team.setStatus(house, actor, id, "REMOVED", rid);
  }
}
