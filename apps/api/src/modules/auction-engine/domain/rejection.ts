import type { BiddingErrorCode } from "@find/contracts";

/**
 * A business-rule rejection. Thrown by domain/application code inside a command; the command
 * processor rolls the command's state changes back, records the rejection durably against the
 * idempotency key and returns it as a structured result. Details must never contain confidential
 * inputs (reserves, other bidders' maximums, internal limits).
 */
export class Rejection extends Error {
  constructor(
    readonly code: BiddingErrorCode,
    readonly issue: string = code,
    readonly field: string = "command",
  ) {
    super(code);
    this.name = "Rejection";
  }
}

export function reject(code: BiddingErrorCode, issue?: string, field?: string): never {
  throw new Rejection(code, issue, field);
}

/** HTTP status for a rejection code (business rejections are 409/422; never 5xx). */
export function httpStatusFor(code: BiddingErrorCode): number {
  switch (code) {
    case "INVALID_AMOUNT":
    case "INVALID_CURRENCY":
    case "BID_TOO_LOW":
    case "BIDDING_LIMIT_EXCEEDED":
    case "BID_TYPE_NOT_ALLOWED":
    case "ALREADY_LEADING":
    case "INSTRUCTION_CHANGE_NOT_ALLOWED":
    case "INSTRUCTION_NOT_FOUND":
      return 422;
    case "BIDDER_NOT_APPROVED":
    case "BIDDER_SUSPENDED":
      return 403;
    case "TEMPORARY_FAILURE":
      return 503;
    default:
      return 409;
  }
}
