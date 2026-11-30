import { Module } from "@nestjs/common";
import { TenancyModule } from "../tenancy/houses.js";
import { InvitationsController, MyRegistrationsController } from "./participation.controllers.js";
import { ParticipationService } from "./participation.service.js";

/** Participation: bidder registration requests and approvals; eligibility interface for package 03. */
@Module({
  imports: [TenancyModule],
  controllers: [MyRegistrationsController, InvitationsController],
  providers: [ParticipationService],
  exports: [ParticipationService],
})
export class ParticipationModule {}
