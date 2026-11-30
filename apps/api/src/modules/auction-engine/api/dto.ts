import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { AUCTION_ENGINE_COMMANDS, CORRECTION_TYPES, LOT_ENGINE_COMMANDS } from "@find/contracts";
import { Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, Matches, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from "class-validator";

const KEY = /^[A-Za-z0-9._:-]{8,100}$/;
const MINOR = /^[0-9]{1,16}$/;

/** Amounts are validated for shape by the engine (INVALID_AMOUNT with a precise issue). */
export class PlaceBidBody {
  @ApiProperty({ example: "125000", description: "Integer minor units as a string" }) @IsString() @MaxLength(40) amountMinor: string;
  @ApiProperty({ example: "ILS" }) @IsString() @MaxLength(3) currency: string;
  @ApiProperty({ example: "bid-2b0c6c9e-7f4a" }) @IsString() @Matches(KEY) idempotencyKey: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) expectedStateVersion?: number;
}

export class SetMaxBidBody {
  @ApiProperty({ example: "500000" }) @IsString() @MaxLength(40) maxAmountMinor: string;
  @ApiProperty({ example: "ILS" }) @IsString() @MaxLength(3) currency: string;
  @ApiProperty() @IsString() @Matches(KEY) idempotencyKey: string;
  @ApiPropertyOptional({ enum: ["MAXIMUM", "FIXED"] }) @IsOptional() @IsIn(["MAXIMUM", "FIXED"]) kind?: "MAXIMUM" | "FIXED";
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) expectedStateVersion?: number;
}

export class CancelMaxBidBody {
  @ApiProperty() @IsString() @Matches(KEY) idempotencyKey: string;
}

export class AfterQuery {
  @ApiPropertyOptional({ default: 0 }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) after?: number;
  @ApiPropertyOptional({ default: 100, maximum: 500 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) limit?: number;
}

export class StaffEventsQuery extends AfterQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(8) lot?: string;
}

export class AuctionCommandBody {
  @ApiProperty({ enum: AUCTION_ENGINE_COMMANDS }) @IsIn(AUCTION_ENGINE_COMMANDS) command: (typeof AUCTION_ENGINE_COMMANDS)[number];
  @ApiProperty() @IsString() @Matches(KEY) idempotencyKey: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) reason?: string | null;
}

export class LotCommandBody {
  @ApiProperty({ enum: LOT_ENGINE_COMMANDS }) @IsIn(LOT_ENGINE_COMMANDS) command: (typeof LOT_ENGINE_COMMANDS)[number];
  @ApiProperty() @IsString() @Matches(KEY) idempotencyKey: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) reason?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) expectedStateVersion?: number;
  @ApiPropertyOptional({ description: "CLOSE only: sell below reserve (auction.correct + rules policy + reason)" }) @IsOptional() @IsBoolean() sellBelowReserve?: boolean;
}

export class CorrectionBody {
  @ApiProperty({ enum: CORRECTION_TYPES }) @IsIn(CORRECTION_TYPES) type: (typeof CORRECTION_TYPES)[number];
  @ApiPropertyOptional({ description: "VOID_BID: public sequence of the bid" }) @IsOptional() @IsInt() @Min(1) bidSequence?: number;
  @ApiProperty({ minLength: 5 }) @IsString() @MinLength(5) @MaxLength(1000) reason: string;
  @ApiProperty() @IsString() @Matches(KEY) idempotencyKey: string;
}

export class IncrementBandBody {
  @ApiProperty({ example: "0" }) @IsString() @Matches(MINOR) fromMinor: string;
  @ApiProperty({ example: "10000", nullable: true }) @ValidateIf((_, v) => v !== null) @IsString() @Matches(MINOR) toMinor: string | null;
  @ApiProperty({ example: "1000" }) @IsString() @Matches(MINOR) incrementMinor: string;
}

export class ScheduleBody {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(120) name: string;
  @ApiProperty({ type: [IncrementBandBody] }) @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => IncrementBandBody) bands: IncrementBandBody[];
}

export class RulesBody {
  @ApiPropertyOptional() @IsOptional() @IsString() incrementScheduleId?: string;
  @ApiPropertyOptional({ type: [IncrementBandBody] }) @IsOptional() @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => IncrementBandBody) increments?: IncrementBandBody[];
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(MINOR) minimumBidMinor?: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @Matches(MINOR) maxBidMinor?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() directBids?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() maxBids?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() absenteeBids?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() jumpBidsAllowed?: boolean;
  @ApiPropertyOptional({ enum: ["REJECT", "ACCEPT"] }) @IsOptional() @IsIn(["REJECT", "ACCEPT"]) offIncrementPolicy?: "REJECT" | "ACCEPT";
  @ApiPropertyOptional({ enum: ["IMMEDIATE", "AT_OPEN"] }) @IsOptional() @IsIn(["IMMEDIATE", "AT_OPEN"]) advanceResolution?: "IMMEDIATE" | "AT_OPEN";
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsISO8601() preBidCutoffAt?: string | null;
  @ApiPropertyOptional({ enum: ["DISALLOW", "ALLOW_ABOVE_PRICE"] }) @IsOptional() @IsIn(["DISALLOW", "ALLOW_ABOVE_PRICE"]) proxyReductionPolicy?: "DISALLOW" | "ALLOW_ABOVE_PRICE";
  @ApiPropertyOptional({ enum: ["DISALLOW", "WHEN_NOT_LEADING"] }) @IsOptional() @IsIn(["DISALLOW", "WHEN_NOT_LEADING"]) proxyCancellationPolicy?: "DISALLOW" | "WHEN_NOT_LEADING";
  @ApiPropertyOptional({ enum: ["HIDDEN", "SHOW_MET"] }) @IsOptional() @IsIn(["HIDDEN", "SHOW_MET"]) reserveVisibility?: "HIDDEN" | "SHOW_MET";
  @ApiPropertyOptional() @IsOptional() @IsBoolean() approvalRequired?: boolean;
  @ApiPropertyOptional({ enum: ["NONE", "MAX_COMMITMENT"] }) @IsOptional() @IsIn(["NONE", "MAX_COMMITMENT"]) aggregateLimitPolicy?: "NONE" | "MAX_COMMITMENT";
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @Matches(MINOR) defaultPerLotLimitMinor?: string | null;
  @ApiPropertyOptional({ enum: ["DISALLOW", "UNSOLD_ONLY"] }) @IsOptional() @IsIn(["DISALLOW", "UNSOLD_ONLY"]) reopenPolicy?: "DISALLOW" | "UNSOLD_ONLY";
  @ApiPropertyOptional({ enum: ["NONE", "RESERVE_OVERRIDE_WITH_AUTHORIZATION"] }) @IsOptional() @IsIn(["NONE", "RESERVE_OVERRIDE_WITH_AUTHORIZATION"]) auctioneerOverridePolicy?: "NONE" | "RESERVE_OVERRIDE_WITH_AUTHORIZATION";
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) reason?: string | null;
}
