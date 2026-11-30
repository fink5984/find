import { ApiPropertyOptional } from "@nestjs/swagger";
import { PAGINATION, type PageDto } from "@find/contracts";
import { Type } from "class-transformer";
import { IsInt, IsOptional, Max, Min } from "class-validator";

/** Shared page/pageSize query parameters with enforced bounds. */
export class PageQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: PAGINATION.maxPage, default: PAGINATION.defaultPage })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PAGINATION.maxPage)
  page: number = PAGINATION.defaultPage;

  @ApiPropertyOptional({ minimum: PAGINATION.minPageSize, maximum: PAGINATION.maxPageSize, default: PAGINATION.defaultPageSize })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(PAGINATION.minPageSize)
  @Max(PAGINATION.maxPageSize)
  pageSize: number = PAGINATION.defaultPageSize;
}

export function skipTake(page: number, pageSize: number): { skip: number; take: number } {
  return { skip: (page - 1) * pageSize, take: pageSize };
}

export function toPage<T>(items: T[], total: number, page: number, pageSize: number): PageDto<T> {
  return { items, page, pageSize, total, totalPages: Math.ceil(total / pageSize) };
}
