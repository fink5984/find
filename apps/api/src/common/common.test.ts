import { describe, expect, it } from "vitest";
import { HouseSlugPipe, LotNumberPipe } from "./params.js";
import { JsonLogger, redact } from "./logger.js";
import { toPage } from "./pagination.js";
import { ApiException } from "./errors.js";

describe("path parameter pipes", () => {
  it("normalises lot numbers", () => {
    expect(new LotNumberPipe().transform("24a")).toBe("24A");
  });

  it("turns malformed identifiers into NOT_FOUND", () => {
    for (const bad of ["../x", "A1", "1-2"]) {
      expect(() => new LotNumberPipe().transform(bad)).toThrow(ApiException);
    }
    expect(() => new HouseSlugPipe().transform("Bad Slug")).toThrow(ApiException);
    expect(() => new HouseSlugPipe().transform("a".repeat(81))).toThrow(ApiException);
  });
});

describe("JsonLogger", () => {
  it("writes one JSON object per line and redacts secrets", () => {
    const lines: string[] = [];
    const logger = new JsonLogger("info", (line) => lines.push(line));
    logger.event("debug", "hidden");
    logger.event("info", "visible", { password: "p", databaseUrl: "postgresql://x", path: "/api" });
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(parsed).toMatchObject({ level: "info", msg: "visible", password: "[redacted]", databaseUrl: "[redacted]", path: "/api" });
  });

  it("redact() leaves ordinary fields untouched", () => {
    expect(redact({ status: 200, authorization: "Bearer x" })).toEqual({ status: 200, authorization: "[redacted]" });
  });
});

describe("toPage", () => {
  it("computes totalPages", () => {
    expect(toPage([1, 2], 25, 1, 2)).toEqual({ items: [1, 2], page: 1, pageSize: 2, total: 25, totalPages: 13 });
    expect(toPage([], 0, 1, 24).totalPages).toBe(0);
  });
});
