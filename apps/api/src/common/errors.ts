import { HttpException, HttpStatus } from "@nestjs/common";
import type { ApiErrorCode, ApiErrorDto } from "@find/contracts";

type Details = NonNullable<ApiErrorDto["error"]["details"]>;

/** An HttpException that already carries the public error code and safe message. */
export class ApiException extends HttpException {
  constructor(
    status: HttpStatus,
    public readonly code: ApiErrorCode,
    message: string,
    public readonly details?: Details,
  ) {
    super(message, status);
  }
}

export function notFound(resource: string): ApiException {
  return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", `${resource} not found`);
}

export function validationFailed(details: Details): ApiException {
  return new ApiException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Request validation failed", details);
}

/** A single business-rule violation reported as a validation error with a stable issue code. */
export function invalid(field: string, issue: string): ApiException {
  return validationFailed([{ field, issue }]);
}

export function unauthenticated(): ApiException {
  return new ApiException(HttpStatus.UNAUTHORIZED, "UNAUTHENTICATED", "Authentication required");
}

/** `reason` is a stable machine-readable code (e.g. "PERMISSION_DENIED", "HOUSE_SUSPENDED"). */
export function forbidden(reason = "PERMISSION_DENIED"): ApiException {
  return new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", reason);
}

/** `reason` is a stable machine-readable code (e.g. "LOT_NUMBER_TAKEN"). */
export function conflict(reason: string, details?: Details): ApiException {
  return new ApiException(HttpStatus.CONFLICT, "CONFLICT", reason, details);
}
