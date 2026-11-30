import { describe, expect, it } from "vitest";
import { bandIssues, previewLadder } from "./increments";

const b = (fromMinor: string, toMinor: string | null, incrementMinor: string) => ({ fromMinor, toMinor, incrementMinor });

describe("increment schedule editor rules", () => {
  it("accepts contiguous bands ending open-ended", () => {
    expect(bandIssues([b("0", "50000", "2500"), b("50000", null, "5000")])).toEqual([]);
  });

  it("reports gaps, overlaps, bad increments and a closed last band", () => {
    expect(bandIssues([b("0", "50000", "2500"), b("60000", null, "5000")])).toContain("BAND_2_GAP_OR_OVERLAP");
    expect(bandIssues([b("0", "50000", "0"), b("50000", null, "5000")])).toContain("BAND_1_INCREMENT_NOT_POSITIVE");
    expect(bandIssues([b("0", "50000", "2500")])).toContain("LAST_BAND_MUST_BE_OPEN_ENDED");
    expect(bandIssues([b("0", null, "2500"), b("50000", null, "5000")])).toContain("BAND_1_OPEN_ENDED_NOT_LAST");
    expect(bandIssues([b("0", "1.5", "2500")])).toContain("BAND_1_INVALID_AMOUNT");
    expect(bandIssues([])).toEqual(["EMPTY"]);
  });

  it("previews the ladder across band boundaries with exact integer arithmetic", () => {
    expect(previewLadder([b("0", "50000", "20000"), b("50000", null, "5000")], "10000", 5)).toEqual(["10000", "30000", "50000", "55000", "60000"]);
    expect(previewLadder([b("0", null, "1")], "9007199254740993", 2)).toEqual(["9007199254740993", "9007199254740994"]);
    expect(previewLadder([b("0", "5", "1")], "1", 3)).toEqual([]);
  });
});
