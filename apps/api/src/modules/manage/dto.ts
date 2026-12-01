import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  AUCTION_FORMATS,
  AUCTION_PUBLICATION_STATUSES,
  HOUSE_ROLES,
  IMPORT_FIELDS,
  REGISTRATION_STATUSES,
  SLUG_MAX_LENGTH,
  SLUG_PATTERN,
  SUPPORTED_CURRENCIES,
  TAX_BASES,
  type AuctionFormat,
  type HouseRole,
  type ImportField,
  type TaxBase,
} from "@find/contracts";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
  type ValidationArguments,
  registerDecorator,
} from "class-validator";
import { PageQueryDto } from "../../common/pagination.js";

const MINOR = /^\d{1,15}$/;
const LOT_NUMBER_INPUT = /^\s*[0-9]{1,6}[A-Za-z]{0,2}\s*$/;
const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);
const emptyToNull = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() || null : value);

/** IANA timezone known to the runtime's ICU data. */
export function IsTimeZone() {
  return (object: object, propertyName: string) =>
    registerDecorator({
      name: "isTimeZone",
      target: object.constructor,
      propertyName,
      validator: {
        validate: (value: unknown) => {
          if (typeof value !== "string" || value.length > 64) return false;
          try {
            new Intl.DateTimeFormat("en", { timeZone: value });
            return true;
          } catch {
            return false;
          }
        },
        defaultMessage: (args: ValidationArguments) => `${args.property} must be an IANA timezone`,
      },
    });
}

export class IncrementRuleInput {
  @ApiProperty({ example: "0" }) @IsString() @Matches(MINOR) fromMinor: string;
  @ApiProperty({ example: "5000" }) @IsString() @Matches(MINOR) incrementMinor: string;
}

/** Shared by create (all required fields) and update (via PartialAuctionInputDto). */
export class AuctionInputDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(SLUG_MAX_LENGTH) @Matches(SLUG_PATTERN) slug?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(/^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/) auctionNumber?: string | null;
  @ApiProperty() @Transform(trim) @IsString() @MinLength(2) @MaxLength(200) title: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(250) subtitle?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(20000) description?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsUUID() coverAssetId?: string | null;
  @ApiPropertyOptional({ enum: AUCTION_FORMATS, description: "Defaults to the house default format" }) @IsOptional() @IsIn(AUCTION_FORMATS) format?: AuctionFormat;
  @ApiPropertyOptional({ enum: SUPPORTED_CURRENCIES, description: "Defaults to the house currency" }) @IsOptional() @IsIn(SUPPORTED_CURRENCIES) currency?: string;
  @ApiPropertyOptional({ example: "Asia/Jerusalem", description: "Defaults to the house timezone" }) @IsOptional() @IsTimeZone() timezone?: string;
  @ApiProperty() @IsISO8601({ strict: true }) startsAt: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsISO8601({ strict: true }) endsAt?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsISO8601({ strict: true }) previewStartsAt?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsISO8601({ strict: true }) previewEndsAt?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(200) location?: string | null;
  @ApiPropertyOptional({ minimum: 0, maximum: 10000 }) @IsOptional() @IsInt() @Min(0) @Max(10000) buyerPremiumBps?: number;
  @ApiPropertyOptional({ minimum: 0, maximum: 10000 }) @IsOptional() @IsInt() @Min(0) @Max(10000) taxRateBps?: number;
  @ApiPropertyOptional({ enum: TAX_BASES }) @IsOptional() @IsIn(TAX_BASES) taxBase?: TaxBase;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(50000) terms?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(10000) shippingInfo?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(10000) collectionInfo?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(1000) contactInfo?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() registrationRequired?: boolean;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(5000) registrationNotes?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsISO8601({ strict: true }) registrationClosesAt?: string | null;
  @ApiPropertyOptional({ type: [IncrementRuleInput] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => IncrementRuleInput)
  biddingRules?: IncrementRuleInput[];
}

export class AuctionPatchDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(SLUG_MAX_LENGTH) @Matches(SLUG_PATTERN) slug?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(/^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/) auctionNumber?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(200) title?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(250) subtitle?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(20000) description?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsUUID() coverAssetId?: string | null;
  @ApiPropertyOptional({ enum: AUCTION_FORMATS }) @IsOptional() @IsIn(AUCTION_FORMATS) format?: AuctionFormat;
  @ApiPropertyOptional({ enum: SUPPORTED_CURRENCIES }) @IsOptional() @IsIn(SUPPORTED_CURRENCIES) currency?: string;
  @ApiPropertyOptional() @IsOptional() @IsTimeZone() timezone?: string;
  @ApiPropertyOptional() @IsOptional() @IsISO8601({ strict: true }) startsAt?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsISO8601({ strict: true }) endsAt?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsISO8601({ strict: true }) previewStartsAt?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsISO8601({ strict: true }) previewEndsAt?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(200) location?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(10000) buyerPremiumBps?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(10000) taxRateBps?: number;
  @ApiPropertyOptional({ enum: TAX_BASES }) @IsOptional() @IsIn(TAX_BASES) taxBase?: TaxBase;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(50000) terms?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(10000) shippingInfo?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(10000) collectionInfo?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(1000) contactInfo?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() registrationRequired?: boolean;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(5000) registrationNotes?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsISO8601({ strict: true }) registrationClosesAt?: string | null;
  @ApiPropertyOptional({ type: [IncrementRuleInput] }) @IsOptional() @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => IncrementRuleInput) biddingRules?: IncrementRuleInput[];
}

export class AuctionListQueryManageDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: AUCTION_PUBLICATION_STATUSES }) @IsOptional() @IsIn(AUCTION_PUBLICATION_STATUSES) status?: (typeof AUCTION_PUBLICATION_STATUSES)[number];
}

export class PublishDto {
  @ApiProperty({ description: "Must be true — explicit confirmation" }) @IsBoolean() confirm: boolean;
  @ApiPropertyOptional({ description: "Future time → SCHEDULED; omitted/past → published now" }) @IsOptional() @IsISO8601({ strict: true }) publishAt?: string;
}

export class TransitionNoteDto {
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(500) note?: string | null;
}

/* ------------------------------ lots ------------------------------ */

export class LotInputDto {
  @ApiProperty({ example: "24A" }) @IsString() @Matches(LOT_NUMBER_INPUT) lotNumber: string;
  @ApiProperty() @Transform(trim) @IsString() @MinLength(1) @MaxLength(250) title: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(250) subtitle?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(20000) description?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(10000) conditionReport?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(10000) provenance?: string | null;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(40, { each: true }) tags?: string[];
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(SLUG_PATTERN) categorySlug?: string | null;
  @ApiProperty({ example: "120000" }) @IsString() @Matches(MINOR) startingPriceMinor: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(MINOR) estimateLowMinor?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(MINOR) estimateHighMinor?: string | null;
  @ApiPropertyOptional({ description: "CONFIDENTIAL" }) @IsOptional() @Transform(emptyToNull) @IsString() @Matches(MINOR) reservePriceMinor?: string | null;
  @ApiPropertyOptional({ description: "CONFIDENTIAL" }) @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(10000) internalNotes?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(100) externalRef?: string | null;
}

export class LotPatchDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(LOT_NUMBER_INPUT) lotNumber?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MinLength(1) @MaxLength(250) title?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(250) subtitle?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(20000) description?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(10000) conditionReport?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(10000) provenance?: string | null;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(40, { each: true }) tags?: string[];
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(SLUG_PATTERN) categorySlug?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(MINOR) startingPriceMinor?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(MINOR) estimateLowMinor?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(MINOR) estimateHighMinor?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(MINOR) reservePriceMinor?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(10000) internalNotes?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(100) externalRef?: string | null;
  @ApiPropertyOptional({ enum: ["DRAFT", "PUBLISHED"] }) @IsOptional() @IsIn(["DRAFT", "PUBLISHED"]) publicationStatus?: "DRAFT" | "PUBLISHED";
  @ApiPropertyOptional({ enum: ["QUEUED", "WITHDRAWN"] }) @IsOptional() @IsIn(["QUEUED", "WITHDRAWN"]) status?: "QUEUED" | "WITHDRAWN";
  @ApiPropertyOptional({ description: "Optimistic concurrency: the updatedAt the client last saw" }) @IsOptional() @IsISO8601({ strict: true }) expectedUpdatedAt?: string;
}

export class LotListQueryDto {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) page: number = 1;
  @ApiPropertyOptional({ maximum: 200 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) pageSize: number = 50;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional({ enum: ["DRAFT", "PUBLISHED"] }) @IsOptional() @IsIn(["DRAFT", "PUBLISHED"]) publication?: "DRAFT" | "PUBLISHED";
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(SLUG_PATTERN) category?: string;
  @ApiPropertyOptional() @IsOptional() @IsIn(["true", "false"]) missingImages?: "true" | "false";
}

/** Phase 04.7: which parts of a sale are copied into its duplicate (a new DRAFT). */
export class AuctionDuplicateCopyDto {
  @ApiPropertyOptional({ description: "Subtitle, description, location, cover image" }) @IsOptional() @IsBoolean() details?: boolean;
  @ApiPropertyOptional({ description: "Terms, shipping, collection, contact and registration settings" }) @IsOptional() @IsBoolean() terms?: boolean;
  @ApiPropertyOptional({ description: "Buyer's premium, tax and bidding increments" }) @IsOptional() @IsBoolean() fees?: boolean;
  @ApiPropertyOptional({ description: "Lots as drafts (texts, category, prices, estimates)" }) @IsOptional() @IsBoolean() lots?: boolean;
  @ApiPropertyOptional({ description: "Lot images (requires lots)" }) @IsOptional() @IsBoolean() images?: boolean;
}

export class AuctionDuplicateDto {
  @ApiProperty() @Transform(trim) @IsString() @MinLength(2) @MaxLength(200) title: string;
  @ApiProperty() @IsISO8601({ strict: true }) startsAt: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(/^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/) auctionNumber?: string | null;
  @ApiProperty({ type: AuctionDuplicateCopyDto }) @ValidateNested() @Type(() => AuctionDuplicateCopyDto) copy: AuctionDuplicateCopyDto;
}

export class BulkLotDto {
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(2000) @IsUUID("all", { each: true }) lotIds: string[];
  @ApiProperty({ enum: ["set_category", "publish", "unpublish", "delete", "withdraw"] }) @IsIn(["set_category", "publish", "unpublish", "delete", "withdraw"]) action: "set_category" | "publish" | "unpublish" | "delete" | "withdraw";
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(SLUG_PATTERN) categorySlug?: string | null;
}

export class ReorderDto {
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10000) @IsUUID("all", { each: true }) ids: string[];
}

export class AttachImageDto {
  @ApiProperty() @IsUUID() assetId: string;
}

/* ------------------------------ media ------------------------------ */

export class UploadSlotRequestDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(255) filename: string;
  @ApiProperty() @IsString() @MaxLength(100) contentType: string;
  @ApiProperty() @IsInt() @Min(1) byteSize: number;
  @ApiPropertyOptional({ enum: ["image", "zip"] }) @IsOptional() @IsIn(["image", "zip"]) kind: "image" | "zip" = "image";
}

export class MediaListQueryDto extends PageQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsIn(["true", "false"]) unattached?: "true" | "false";
  @ApiPropertyOptional({ enum: ["READY", "REJECTED", "PENDING"] }) @IsOptional() @IsIn(["READY", "REJECTED", "PENDING"]) status?: "READY" | "REJECTED" | "PENDING";
}

export class AutoMatchDto {
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(5000) @IsUUID("all", { each: true }) assetIds?: string[];
}

/* ------------------------------ import ----------------------------- */

export class ImportMappingDto {
  @ApiProperty({ description: "field → column index (0-based) or null", example: { lotNumber: 0, title: 1, startingPrice: 4 } })
  @Transform(({ value }: { value: unknown }) => value)
  mapping: Partial<Record<ImportField, number | null>>;

  @ApiPropertyOptional({ enum: ["skip", "update_drafts"] }) @IsOptional() @IsIn(["skip", "update_drafts"]) onDuplicate: "skip" | "update_drafts" = "skip";
}

export const VALID_IMPORT_FIELDS: ReadonlySet<string> = new Set(IMPORT_FIELDS);

/* ------------------------------ team ------------------------------- */

export class InviteDto {
  @ApiProperty() @Transform(({ value }: { value: unknown }) => (typeof value === "string" ? value.trim().toLowerCase() : value)) @IsEmail() @MaxLength(254) email: string;
  @ApiProperty({ enum: HOUSE_ROLES }) @IsIn(HOUSE_ROLES) role: HouseRole;
}

export class ChangeRoleDto {
  @ApiProperty({ enum: HOUSE_ROLES }) @IsIn(HOUSE_ROLES) role: HouseRole;
}

export class HouseSettingsDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(160) name?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(5000) description?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(120) city?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(/^[A-Z]{2}$/) countryCode?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsTimeZone() timezone?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(/^https:\/\/[^\s]{3,290}$/) websiteUrl?: string | null;
  @ApiPropertyOptional({ enum: SUPPORTED_CURRENCIES }) @IsOptional() @IsIn(SUPPORTED_CURRENCIES) defaultCurrency?: string;
  @ApiPropertyOptional({ enum: ["DRAFT", "PUBLISHED"] }) @IsOptional() @IsIn(["DRAFT", "PUBLISHED"]) publicationStatus?: "DRAFT" | "PUBLISHED";
  /* Phase 04.5 profile fields */
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(200) addressLine?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(/^[A-Za-z0-9 -]{2,20}$/) postalCode?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsEmail() @MaxLength(254) contactEmail?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(/^\+?[0-9][0-9 ()-]{5,38}$/) contactPhone?: string | null;
  @ApiPropertyOptional({ description: "READY media asset of this house, or null" }) @IsOptional() @Transform(emptyToNull) @IsUUID() logoAssetId?: string | null;
  @ApiPropertyOptional({ description: "READY media asset of this house, or null" }) @IsOptional() @Transform(emptyToNull) @IsUUID() coverAssetId?: string | null;
}

/* --------------------------- registrations ------------------------- */

export class RegistrationListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: REGISTRATION_STATUSES }) @IsOptional() @IsIn(REGISTRATION_STATUSES) status?: (typeof REGISTRATION_STATUSES)[number];
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(SLUG_PATTERN) auction?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(100) q?: string;
}

export class RegistrationDecisionDto {
  @ApiProperty({ enum: ["approve", "decline", "request_info", "set_limit", "suspend", "revoke", "reinstate"] })
  @IsIn(["approve", "decline", "request_info", "set_limit", "suspend", "revoke", "reinstate"])
  action: "approve" | "decline" | "request_info" | "set_limit" | "suspend" | "revoke" | "reinstate";
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(/^[1-9]\d{0,14}$/) biddingLimitMinor?: string | null;
  /** Package 03: per-lot commitment limit (null clears it). */
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @Matches(/^[1-9]\d{0,14}$/) perLotLimitMinor?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(2000) staffMessage?: string | null;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(2000) internalNote?: string | null;
}
