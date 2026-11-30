import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { type JsonLogger } from "./logger.js";

const INCOMING_ID = /^[A-Za-z0-9._-]{8,64}$/;

export interface RequestWithId extends Request {
  requestId?: string;
}

/**
 * Assigns a request id (honours a well-formed incoming X-Request-Id), echoes it in the
 * response and writes one structured access-log line per request. Logs the path only —
 * never query strings, headers or bodies.
 */
export function requestContextMiddleware(logger: JsonLogger) {
  return (req: RequestWithId, res: Response, next: NextFunction): void => {
    const incoming = req.header("x-request-id");
    const requestId = incoming && INCOMING_ID.test(incoming) ? incoming : randomUUID();
    req.requestId = requestId;
    res.setHeader("X-Request-Id", requestId);
    const started = process.hrtime.bigint();
    res.on("finish", () => {
      const durationMs = Number((process.hrtime.bigint() - started) / 1_000_000n);
      const level = res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info";
      logger.event(level, "http_request", {
        requestId,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        durationMs,
      });
    });
    next();
  };
}
