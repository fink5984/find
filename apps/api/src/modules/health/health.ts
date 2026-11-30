import { Controller, Get, Header, HttpStatus, Module, Res } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiServiceUnavailableResponse, ApiTags } from "@nestjs/swagger";
import { type HealthDto, type ReadinessDto } from "@find/contracts";
import { SkipThrottle } from "@nestjs/throttler";
import type { Response } from "express";
import { PrismaService } from "../../database/prisma.service.js";
import { HealthSchema, ReadinessSchema } from "../../openapi/schemas.js";

@ApiTags("health")
@SkipThrottle()
@Controller("health")
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @Header("Cache-Control", "no-store")
  @ApiOperation({ summary: "Liveness: the process is up (does not touch the database)" })
  @ApiOkResponse({ type: HealthSchema })
  live(): HealthDto {
    return { status: "ok" };
  }

  @Get("ready")
  @Header("Cache-Control", "no-store")
  @ApiOperation({ summary: "Readiness: the database answers a trivial query" })
  @ApiOkResponse({ type: ReadinessSchema })
  @ApiServiceUnavailableResponse({ type: ReadinessSchema })
  async ready(@Res({ passthrough: true }) res: Response): Promise<ReadinessDto> {
    const up = await this.prisma.ping();
    if (!up) res.status(HttpStatus.SERVICE_UNAVAILABLE);
    return { status: up ? "ready" : "not_ready", checks: { database: up ? "up" : "down" } };
  }
}

@Module({ controllers: [HealthController] })
export class HealthModule {}
