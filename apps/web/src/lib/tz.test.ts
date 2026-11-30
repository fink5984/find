import { describe, expect, it } from "vitest";
import { isoToZonedInput, zonedInputToIso } from "./tz";

describe("timezone conversion", () => {
  it("converts auction wall-clock time to UTC and back", () => {
    expect(zonedInputToIso("2026-12-03T19:00", "Asia/Jerusalem")).toBe("2026-12-03T17:00:00.000Z"); // winter +02
    expect(zonedInputToIso("2026-07-03T19:00", "Asia/Jerusalem")).toBe("2026-07-03T16:00:00.000Z"); // summer +03
    expect(zonedInputToIso("2026-12-03T18:00", "America/New_York")).toBe("2026-12-03T23:00:00.000Z");
    expect(isoToZonedInput("2026-12-03T17:00:00.000Z", "Asia/Jerusalem")).toBe("2026-12-03T19:00");
    expect(isoToZonedInput("2026-12-03T23:00:00.000Z", "America/New_York")).toBe("2026-12-03T18:00");
  });

  it("round-trips across a DST change and rejects garbage", () => {
    const iso = zonedInputToIso("2026-03-29T12:00", "Europe/London")!;
    expect(isoToZonedInput(iso, "Europe/London")).toBe("2026-03-29T12:00");
    expect(zonedInputToIso("", "UTC")).toBeNull();
    expect(zonedInputToIso("tomorrow", "UTC")).toBeNull();
  });
});
