import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { BROADCAST_FAILURE_POLICIES, HALL_DISPLAY_MODES, LIVE_COMMANDS, LIVE_CONTROL_ACTIONS, LIVE_PHONE_STATUSES, LIVE_QUEUE_ACTIONS, LIVE_STAFF_ROLES } from "@find/contracts";
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from "class-validator";

const KEY = /^[A-Za-z0-9._:-]{8,100}$/;
const CLIENT = /^[A-Za-z0-9_-]{8,64}$/;
const LOT = /^[0-9]{1,6}[A-Za-z]{0,2}$/;

export class CreateSessionBody {
  @ApiPropertyOptional({ nullable: true, minimum: 3, maximum: 600 }) @IsOptional() @IsInt() @Min(3) @Max(600) autoAdvanceSeconds?: number | null;
  @ApiPropertyOptional({ enum: BROADCAST_FAILURE_POLICIES }) @IsOptional() @IsIn(BROADCAST_FAILURE_POLICIES) broadcastFailurePolicy?: (typeof BROADCAST_FAILURE_POLICIES)[number];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() publicBidSources?: boolean;
}

export class ReadyBody {
  @ApiProperty() @IsBoolean() ready: boolean;
}

export class StaffBody {
  @ApiProperty() @IsUUID() userId: string;
  @ApiProperty({ enum: LIVE_STAFF_ROLES }) @IsIn(LIVE_STAFF_ROLES) role: (typeof LIVE_STAFF_ROLES)[number];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() remove?: boolean;
}

export class LiveCommandBody {
  @ApiProperty({ enum: LIVE_COMMANDS }) @IsIn(LIVE_COMMANDS) command: (typeof LIVE_COMMANDS)[number];
  @ApiProperty() @IsString() @Matches(KEY) idempotencyKey: string;
  @ApiProperty() @IsString() @Matches(CLIENT) clientId: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(LOT) lotNumber?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) expectedStateVersion?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) reason?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() sellBelowReserve?: boolean;
}

export class StaffBidBody {
  @ApiProperty() @IsString() @Matches(KEY) idempotencyKey: string;
  @ApiProperty() @IsString() @Matches(CLIENT) clientId: string;
  @ApiProperty({ example: "125000" }) @IsString() @MaxLength(40) amountMinor: string;
  @ApiProperty({ example: "ILS" }) @IsString() @MaxLength(3) currency: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) expectedStateVersion?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(/^[0-9]{1,5}[A-Za-z]?$/) paddleNumber?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() phoneAssignmentId?: string;
}

export class QueueBody {
  @ApiProperty({ enum: LIVE_QUEUE_ACTIONS }) @IsIn(LIVE_QUEUE_ACTIONS) action: (typeof LIVE_QUEUE_ACTIONS)[number];
  @ApiProperty() @IsString() @Matches(LOT) lotNumber: string;
  @ApiProperty() @IsString() @Matches(CLIENT) clientId: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(100_000) toPosition?: number;
}

export class ControlBody {
  @ApiProperty({ enum: LIVE_CONTROL_ACTIONS }) @IsIn(LIVE_CONTROL_ACTIONS) action: (typeof LIVE_CONTROL_ACTIONS)[number];
  @ApiProperty() @IsString() @Matches(CLIENT) clientId: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() toUserId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) reason?: string;
}

export class PaddleBody {
  @ApiProperty() @IsUUID() bidderUserId: string;
  @ApiProperty({ example: "101" }) @IsString() @Matches(/^[0-9]{1,5}[A-Za-z]?$/) paddleNumber: string;
  @ApiProperty() @IsBoolean() identityVerified: boolean;
}

export class PhoneBody {
  @ApiProperty() @IsUUID() bidderUserId: string;
  @ApiProperty() @IsUUID() staffUserId: string;
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @IsString({ each: true }) @Matches(LOT, { each: true }) lotNumbers: string[];
}

export class PhoneStatusBody {
  @ApiProperty({ enum: LIVE_PHONE_STATUSES }) @IsIn(LIVE_PHONE_STATUSES) status: (typeof LIVE_PHONE_STATUSES)[number];
}

export class BidderSearchQuery {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(80) q: string;
}

export class SnapshotQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(CLIENT) clientId?: string;
}

export class EventsQuery {
  @ApiPropertyOptional({ default: 0 }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) after?: number;
  @ApiPropertyOptional({ default: 200 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) limit?: number;
}

export class DisplayBody {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(80) label: string;
  @ApiProperty({ enum: HALL_DISPLAY_MODES }) @IsIn(HALL_DISPLAY_MODES) mode: (typeof HALL_DISPLAY_MODES)[number];
  @ApiPropertyOptional({ default: 12, minimum: 1, maximum: 72 }) @IsOptional() @IsInt() @Min(1) @Max(72) ttlHours?: number;
}

export class BroadcastBody {
  @ApiProperty({ enum: ["START", "STOP", "PAUSE", "RESUME"] }) @IsIn(["START", "STOP", "PAUSE", "RESUME"]) action: "START" | "STOP" | "PAUSE" | "RESUME";
}

export class PublisherTokenBody {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() takeover?: boolean;
}

export class BroadcastReportBody {
  @ApiProperty({ enum: ["CONNECTING", "RECONNECTING", "BROADCAST_PAUSED"] }) @IsIn(["CONNECTING", "RECONNECTING", "BROADCAST_PAUSED"]) status: "CONNECTING" | "RECONNECTING" | "BROADCAST_PAUSED";
}

export class IngressBody {
  @ApiProperty({ enum: ["RTMP", "WHIP"] }) @IsIn(["RTMP", "WHIP"]) inputType: "RTMP" | "WHIP";
  @ApiPropertyOptional() @IsOptional() @IsBoolean() confirmSwitch?: boolean;
}

export class RecordingBody {
  @ApiProperty({ enum: ["START", "STOP"] }) @IsIn(["START", "STOP"]) action: "START" | "STOP";
}
