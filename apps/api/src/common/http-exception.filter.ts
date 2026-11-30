import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, HttpStatus } from "@nestjs/common";
import type { ApiErrorCode, ApiErrorDto } from "@find/contracts";
import type { Response } from "express";
import { ApiException } from "./errors.js";
import { type JsonLogger } from "./logger.js";
import { type RequestWithId } from "./request-context.js";

const CODE_BY_STATUS: Partial<Record<number, ApiErrorCode>> = {
  [HttpStatus.BAD_REQUEST]: "VALIDATION_FAILED",
  [HttpStatus.UNAUTHORIZED]: "UNAUTHENTICATED",
  [HttpStatus.FORBIDDEN]: "FORBIDDEN",
  [HttpStatus.CONFLICT]: "CONFLICT",
  [HttpStatus.PAYLOAD_TOO_LARGE]: "VALIDATION_FAILED",
  [HttpStatus.NOT_FOUND]: "NOT_FOUND",
  [HttpStatus.METHOD_NOT_ALLOWED]: "NOT_FOUND",
  [HttpStatus.TOO_MANY_REQUESTS]: "RATE_LIMITED",
  [HttpStatus.SERVICE_UNAVAILABLE]: "SERVICE_UNAVAILABLE",
};

/** Framework-error messages; engine codes carry their own stable code as the message. */
const SAFE_MESSAGE: Partial<Record<ApiErrorCode, string>> = {
  VALIDATION_FAILED: "Request validation failed",
  UNAUTHENTICATED: "Authentication required",
  FORBIDDEN: "Forbidden",
  CONFLICT: "Conflict",
  NOT_FOUND: "Resource not found",
  RATE_LIMITED: "Too many requests",
  SERVICE_UNAVAILABLE: "Service unavailable",
  INTERNAL_ERROR: "Internal server error",
};

/**
 * Converts every error into the structured ApiErrorDto envelope. Unexpected errors are
 * logged with their stack server-side and returned as a generic 500 without internals.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(private readonly logger: JsonLogger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<RequestWithId>();
    const requestId = req.requestId;

    let status: number = HttpStatus.INTERNAL_SERVER_ERROR;
    let code: ApiErrorCode = "INTERNAL_ERROR";
    let message = SAFE_MESSAGE.INTERNAL_ERROR!;
    let details: ApiErrorDto["error"]["details"];

    if (exception instanceof ApiException) {
      status = exception.getStatus();
      code = exception.code;
      message = exception.message;
      details = exception.details;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      code = CODE_BY_STATUS[status] ?? (status >= 500 ? "INTERNAL_ERROR" : "VALIDATION_FAILED");
      // Framework messages (e.g. "Cannot GET /x") are replaced with stable safe text.
      message = SAFE_MESSAGE[code] ?? code;
    }

    if (status >= 500) {
      this.logger.event("error", "unhandled_exception", {
        requestId,
        path: req.path,
        error: exception instanceof Error ? exception.message : String(exception),
        stack: exception instanceof Error ? exception.stack : undefined,
      });
    }

    const body: ApiErrorDto = { error: { code, message, ...(details ? { details } : {}), ...(requestId ? { requestId } : {}) } };
    res.status(status).json(body);
  }
}
