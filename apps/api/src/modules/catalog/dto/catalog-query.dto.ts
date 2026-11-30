import { ApiPropertyOptional } from "@nestjs/swagger";
import {
  AUCTION_SORTS,
  AUCTION_WHEN,
  HOUSE_SORTS,
  LOT_SORTS,
  SEARCH,
  SLUG_MAX_LENGTH,
  SLUG_PATTERN,
  type AuctionListQuery,
  type AuctionSort,
  type AuctionWhen,
  type HouseSort,
  type LotSearchQuery,
  type LotSort,
} from "@find/contracts";
import { Transform } from "class-transformer";
import { IsIn, IsOptional, IsString, Matches, MaxLength } from "class-validator";
import { PageQueryDto } from "../../../common/pagination.js";

const trimToUndefined = ({ value }: { value: unknown }): unknown =>
  typeof value === "string" ? value.trim() || undefined : value;

export class HouseListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: HOUSE_SORTS, default: HOUSE_SORTS[0] })
  @IsOptional()
  @IsIn(HOUSE_SORTS)
  sort: HouseSort = HOUSE_SORTS[0];
}

export class AuctionListQueryDto extends PageQueryDto implements AuctionListQuery {
  @ApiPropertyOptional({ description: "House slug", maxLength: SLUG_MAX_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(SLUG_MAX_LENGTH)
  @Matches(SLUG_PATTERN, { message: "house must be a slug" })
  house?: string;

  @ApiPropertyOptional({ enum: AUCTION_WHEN, default: "upcoming" })
  @IsOptional()
  @IsIn(AUCTION_WHEN)
  when: AuctionWhen = "upcoming";

  @ApiPropertyOptional({ enum: AUCTION_SORTS, default: AUCTION_SORTS[0] })
  @IsOptional()
  @IsIn(AUCTION_SORTS)
  sort: AuctionSort = AUCTION_SORTS[0];
}

export class AuctionLotsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: LOT_SORTS, default: LOT_SORTS[0] })
  @IsOptional()
  @IsIn(LOT_SORTS)
  sort: LotSort = LOT_SORTS[0];
}

export class LotSearchQueryDto extends PageQueryDto implements LotSearchQuery {
  @ApiPropertyOptional({ description: "Free text (title, description) or exact lot number", maxLength: SEARCH.maxQueryLength })
  @IsOptional()
  @Transform(trimToUndefined)
  @IsString()
  @MaxLength(SEARCH.maxQueryLength)
  q?: string;

  @ApiPropertyOptional({ enum: AUCTION_WHEN, default: "all" })
  @IsOptional()
  @IsIn(AUCTION_WHEN)
  when: AuctionWhen = "all";

  @ApiPropertyOptional({ description: "Category slug" })
  @IsOptional()
  @IsString()
  @MaxLength(SLUG_MAX_LENGTH)
  @Matches(SLUG_PATTERN, { message: "category must be a slug" })
  category?: string;

  @ApiPropertyOptional({ description: "House slug" })
  @IsOptional()
  @IsString()
  @MaxLength(SLUG_MAX_LENGTH)
  @Matches(SLUG_PATTERN, { message: "house must be a slug" })
  house?: string;

  @ApiPropertyOptional({ enum: LOT_SORTS, default: LOT_SORTS[0] })
  @IsOptional()
  @IsIn(LOT_SORTS)
  sort: LotSort = LOT_SORTS[0];
}
