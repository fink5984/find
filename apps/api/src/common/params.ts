import { Injectable, type PipeTransform } from "@nestjs/common";
import { normalizeLotNumber, SLUG_MAX_LENGTH, SLUG_PATTERN } from "@find/contracts";
import { notFound } from "./errors.js";

/**
 * Path parameters identify resources. A malformed identifier cannot match any resource,
 * so it yields 404 (same as a well-formed but unknown one) without touching the database.
 */
@Injectable()
export class HouseSlugPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (typeof value !== "string" || value.length > SLUG_MAX_LENGTH || !SLUG_PATTERN.test(value)) throw notFound("House");
    return value;
  }
}

@Injectable()
export class AuctionSlugPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (typeof value !== "string" || value.length > SLUG_MAX_LENGTH || !SLUG_PATTERN.test(value)) throw notFound("Auction");
    return value;
  }
}

@Injectable()
export class LotNumberPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    const normalized = typeof value === "string" ? normalizeLotNumber(value) : null;
    if (!normalized) throw notFound("Lot");
    return normalized;
  }
}
