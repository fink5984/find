/**
 * OpenAPI schema classes. Each `implements` its @find/contracts interface, so the compiler
 * fails if the documented shape drifts from the contract.
 */
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  AUCTION_FORMATS,
  LOT_STATUSES,
  PUBLIC_AUCTION_STATUSES,
  type ApiErrorCode,
  type ApiErrorDto,
  type AuctionDetailDto,
  type AuctionFormat,
  type AuctionRefDto,
  type AuctionSummaryDto,
  type CategoryDto,
  type CategoryRefDto,
  type HealthDto,
  type HouseDetailDto,
  type HouseRefDto,
  type HouseSummaryDto,
  type ImageDto,
  type LotDetailDto,
  type LotStatus,
  type LotSummaryDto,
  type MoneyDto,
  type PageDto,
  type PublicAuctionStatus,
  type ReadinessDto,
} from "@find/contracts";

export class MoneySchema implements MoneyDto {
  @ApiProperty({ example: "150000", description: "Integer minor units as a base-10 string (no floats)." })
  amountMinor: string;
  @ApiProperty({ example: "ILS", description: "ISO 4217 code." })
  currency: string;
}

export class LocalizedNameSchema {
  @ApiProperty() he: string;
  @ApiProperty() en: string;
}

export class ImageSchema implements ImageDto {
  @ApiProperty({ example: "/media/u/seed/vase-a.svg" }) url: string;
  @ApiProperty() width: number;
  @ApiProperty() height: number;
  @ApiProperty() alt: string;
}

export class HouseRefSchema implements HouseRefDto {
  @ApiProperty({ example: "beit-arava" }) slug: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: ImageSchema, nullable: true, required: false }) logo?: ImageDto | null;
}

export class HouseSummarySchema extends HouseRefSchema implements HouseSummaryDto {
  @ApiProperty({ type: String, nullable: true }) city: string | null;
  @ApiProperty({ type: String, nullable: true, example: "IL" }) countryCode: string | null;
  @ApiProperty() auctionCount: number;
}

export class HouseDetailSchema extends HouseSummarySchema implements HouseDetailDto {
  @ApiProperty({ type: String, nullable: true }) description: string | null;
  @ApiProperty({ type: String, nullable: true }) websiteUrl: string | null;
  @ApiProperty({ example: "Asia/Jerusalem", description: "IANA timezone" }) timezone: string;
}

export class CategoryRefSchema implements CategoryRefDto {
  @ApiProperty({ example: "art-design" }) slug: string;
  @ApiProperty({ type: LocalizedNameSchema }) name: { he: string; en: string };
}

export class CategorySchema extends CategoryRefSchema implements CategoryDto {
  @ApiProperty() lotCount: number;
}

export class AuctionRefSchema implements AuctionRefDto {
  @ApiProperty() slug: string;
  @ApiProperty() title: string;
  @ApiProperty({ enum: PUBLIC_AUCTION_STATUSES }) status: PublicAuctionStatus;
  @ApiProperty({ enum: AUCTION_FORMATS }) format: AuctionFormat;
  @ApiProperty({ format: "date-time" }) startsAt: string;
  @ApiProperty({ example: "Asia/Jerusalem" }) timezone: string;
}

export class AuctionSummarySchema implements AuctionSummaryDto {
  @ApiProperty() slug: string;
  @ApiProperty() title: string;
  @ApiProperty({ type: HouseRefSchema }) house: HouseRefDto;
  @ApiProperty({ enum: AUCTION_FORMATS }) format: AuctionFormat;
  @ApiProperty({ enum: PUBLIC_AUCTION_STATUSES }) status: PublicAuctionStatus;
  @ApiProperty({ format: "date-time" }) startsAt: string;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) endsAt: string | null;
  @ApiProperty({ example: "Asia/Jerusalem" }) timezone: string;
  @ApiProperty({ example: "ILS" }) currency: string;
  @ApiProperty({ type: String, nullable: true }) location: string | null;
  @ApiProperty() lotCount: number;
  @ApiProperty({ type: ImageSchema, nullable: true }) coverImage: ImageDto | null;
}

export class AuctionDetailSchema extends AuctionSummarySchema implements AuctionDetailDto {
  @ApiProperty({ type: String, nullable: true }) description: string | null;
}

export class LotSummarySchema implements LotSummaryDto {
  @ApiProperty({ example: "24A" }) lotNumber: string;
  @ApiProperty() title: string;
  @ApiProperty({ enum: LOT_STATUSES }) status: LotStatus;
  @ApiProperty({ type: HouseRefSchema }) house: HouseRefDto;
  @ApiProperty({ type: AuctionRefSchema }) auction: AuctionRefDto;
  @ApiProperty({ type: CategoryRefSchema, nullable: true }) category: CategoryRefDto | null;
  @ApiProperty({ type: MoneySchema, description: "Opening price set by the house — not a bid." }) startingPrice: MoneyDto;
  @ApiProperty({ type: MoneySchema, nullable: true }) estimateLow: MoneyDto | null;
  @ApiProperty({ type: MoneySchema, nullable: true }) estimateHigh: MoneyDto | null;
  @ApiProperty({ type: ImageSchema, nullable: true }) primaryImage: ImageDto | null;
}

export class LotDetailSchema extends LotSummarySchema implements LotDetailDto {
  @ApiProperty({ type: String, nullable: true }) description: string | null;
  @ApiProperty({ type: [ImageSchema] }) images: ImageDto[];
  @ApiProperty({ type: String, nullable: true }) previousLotNumber: string | null;
  @ApiProperty({ type: String, nullable: true }) nextLotNumber: string | null;
}

abstract class PageMeta {
  @ApiProperty() page: number;
  @ApiProperty() pageSize: number;
  @ApiProperty() total: number;
  @ApiProperty() totalPages: number;
}

export class HousePageSchema extends PageMeta implements PageDto<HouseSummaryDto> {
  @ApiProperty({ type: [HouseSummarySchema] }) items: HouseSummaryDto[];
}
export class AuctionPageSchema extends PageMeta implements PageDto<AuctionSummaryDto> {
  @ApiProperty({ type: [AuctionSummarySchema] }) items: AuctionSummaryDto[];
}
export class LotPageSchema extends PageMeta implements PageDto<LotSummaryDto> {
  @ApiProperty({ type: [LotSummarySchema] }) items: LotSummaryDto[];
}

export class ErrorDetailSchema {
  @ApiProperty() field: string;
  @ApiProperty() issue: string;
}

export class ErrorBodySchema {
  @ApiProperty({ enum: ["VALIDATION_FAILED", "NOT_FOUND", "RATE_LIMITED", "SERVICE_UNAVAILABLE", "INTERNAL_ERROR"] })
  code: ApiErrorCode;
  @ApiProperty() message: string;
  @ApiPropertyOptional({ type: [ErrorDetailSchema] }) details?: { field: string; issue: string }[];
  @ApiPropertyOptional() requestId?: string;
}

export class ApiErrorSchema implements ApiErrorDto {
  @ApiProperty({ type: ErrorBodySchema }) error: ErrorBodySchema;
}

export class HealthSchema implements HealthDto {
  @ApiProperty({ enum: ["ok"] }) status: "ok";
}

export class ReadinessChecksSchema {
  @ApiProperty({ enum: ["up", "down"] }) database: "up" | "down";
}

export class ReadinessSchema implements ReadinessDto {
  @ApiProperty({ enum: ["ready", "not_ready"] }) status: "ready" | "not_ready";
  @ApiProperty({ type: ReadinessChecksSchema }) checks: { database: "up" | "down" };
}
