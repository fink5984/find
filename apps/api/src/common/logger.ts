import { type LoggerService } from "@nestjs/common";
import { type LogLevel } from "../config/app-config.js";

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/** Keys whose values must never reach logs. */
const REDACT = /pass(word)?|secret|token|authorization|cookie|database_?url|connection_?string/i;

export type LogFields = Record<string, unknown>;

export function redact(fields: LogFields): LogFields {
  const out: LogFields = {};
  for (const [key, value] of Object.entries(fields)) {
    out[key] = REDACT.test(key) ? "[redacted]" : value;
  }
  return out;
}

/**
 * Structured JSON-lines logger (one object per line on stdout/stderr), compatible with the
 * NestJS LoggerService interface so framework logs share the same format.
 */
export class JsonLogger implements LoggerService {
  constructor(
    private readonly minLevel: LogLevel = "info",
    private readonly write: (line: string, level: LogLevel) => void = defaultWrite,
  ) {}

  log(message: unknown, ...rest: unknown[]): void {
    this.emit("info", message, rest);
  }
  error(message: unknown, ...rest: unknown[]): void {
    this.emit("error", message, rest);
  }
  warn(message: unknown, ...rest: unknown[]): void {
    this.emit("warn", message, rest);
  }
  debug(message: unknown, ...rest: unknown[]): void {
    this.emit("debug", message, rest);
  }
  verbose(message: unknown, ...rest: unknown[]): void {
    this.emit("debug", message, rest);
  }

  /** Preferred API for application code: a message plus structured fields. */
  event(level: LogLevel, msg: string, fields: LogFields = {}): void {
    if (ORDER[level] < ORDER[this.minLevel]) return;
    this.write(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...redact(fields) }), level);
  }

  private emit(level: LogLevel, message: unknown, rest: unknown[]): void {
    // Nest passes (message, context) or (message, stack, context).
    const context = typeof rest.at(-1) === "string" ? (rest.at(-1) as string) : undefined;
    const stack = rest.length > 1 && typeof rest[0] === "string" ? rest[0] : undefined;
    const msg = message instanceof Error ? message.message : typeof message === "string" ? message : JSON.stringify(message);
    this.event(level, msg, { ...(context ? { context } : {}), ...(stack ? { stack } : {}) });
  }
}

function defaultWrite(line: string, level: LogLevel): void {
  (level === "error" || level === "warn" ? process.stderr : process.stdout).write(line + "\n");
}
