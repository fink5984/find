import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from "@nestjs/common";
import { ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { SLUG_PATTERN } from "@find/contracts";
import { Transform } from "class-transformer";
import { IsOptional, IsString, Matches, MaxLength, MinLength } from "class-validator";
import { type Actor, AuthGuard, CurrentActor, RequestId } from "../identity/guards.js";
import { TeamService } from "../tenancy/team.service.js";
import { ParticipationService } from "./participation.service.js";

const emptyToNull = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() || null : value);

class RequestRegistrationDto {
  @ApiProperty() @IsString() @Matches(SLUG_PATTERN) houseSlug: string;
  @ApiProperty() @IsString() @Matches(SLUG_PATTERN) auctionSlug: string;
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToNull) @IsString() @MaxLength(2000) message?: string | null;
}

class RespondDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(2000) message: string;
}

class LookupQuery {
  @ApiProperty() @IsString() @Matches(SLUG_PATTERN) house: string;
  @ApiProperty() @IsString() @Matches(SLUG_PATTERN) auction: string;
}

const UUID = new ParseUUIDPipe({ errorHttpStatusCode: 404 });

@ApiTags("account")
@Controller("me/registrations")
@UseGuards(AuthGuard)
export class MyRegistrationsController {
  constructor(private readonly participation: ParticipationService) {}

  @Get()
  list(@CurrentActor() actor: Actor) {
    return this.participation.listMine(actor);
  }

  @Get("lookup")
  lookup(@CurrentActor() actor: Actor, @Query() q: LookupQuery) {
    return this.participation.mineForAuction(actor, q.house, q.auction);
  }

  @Post()
  request(@CurrentActor() actor: Actor, @Body() body: RequestRegistrationDto, @RequestId() rid: string | null) {
    return this.participation.request(actor, body.houseSlug, body.auctionSlug, body.message ?? null, rid);
  }

  @Post(":id/respond")
  @HttpCode(200)
  respond(@CurrentActor() actor: Actor, @Param("id", UUID) id: string, @Body() body: RespondDto, @RequestId() rid: string | null) {
    return this.participation.respond(actor, id, body.message, rid);
  }

  @Post(":id/withdraw")
  @HttpCode(200)
  withdraw(@CurrentActor() actor: Actor, @Param("id", UUID) id: string, @RequestId() rid: string | null) {
    return this.participation.withdraw(actor, id, rid);
  }
}

@ApiTags("account")
@Controller("invitations")
export class InvitationsController {
  constructor(private readonly team: TeamService) {}

  @Get(":token")
  preview(@Param("token") token: string) {
    return this.team.preview(token);
  }

  @Post(":token/accept")
  @HttpCode(200)
  @UseGuards(AuthGuard)
  accept(@Param("token") token: string, @CurrentActor() actor: Actor, @RequestId() rid: string | null) {
    return this.team.accept(token, actor, rid);
  }
}
