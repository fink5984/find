import { describe, expect, it } from "vitest";
import { bpsToPercent, canAssignRole, canManageMember, hasPermission, minorToDecimalString, minorToString, normalizeLotNumber, parseDecimalToMinor, SLUG_PATTERN } from "./index.js";

describe("minorToDecimalString", () => {
  it("formats two-decimal currencies exactly", () => {
    expect(minorToDecimalString("150050", 2)).toBe("1500.50");
    expect(minorToDecimalString("5", 2)).toBe("0.05");
    expect(minorToDecimalString("0", 2)).toBe("0.00");
  });

  it("handles zero- and three-decimal currencies", () => {
    expect(minorToDecimalString("1500", 0)).toBe("1500");
    expect(minorToDecimalString("1234", 3)).toBe("1.234");
  });

  it("is exact beyond Number.MAX_SAFE_INTEGER", () => {
    expect(minorToDecimalString("900719925474099312", 2)).toBe("9007199254740993.12");
  });

  it("handles negatives and leading zeros", () => {
    expect(minorToDecimalString("-250", 2)).toBe("-2.50");
    expect(minorToDecimalString("000250", 2)).toBe("2.50");
  });

  it("rejects non-integer input", () => {
    expect(() => minorToDecimalString("12.5", 2)).toThrow(RangeError);
    expect(() => minorToDecimalString("1e5", 2)).toThrow(RangeError);
    expect(() => minorToDecimalString("100", 7)).toThrow(RangeError);
  });
});

describe("minorToString", () => {
  it("serialises bigint without precision loss", () => {
    expect(minorToString(9007199254740993n)).toBe("9007199254740993");
  });
});

describe("normalizeLotNumber", () => {
  it("accepts numeric and suffixed lot numbers, upper-casing", () => {
    expect(normalizeLotNumber("24")).toBe("24");
    expect(normalizeLotNumber("24a")).toBe("24A");
    expect(normalizeLotNumber(" 1003BB ")).toBe("1003BB");
  });

  it("rejects malformed values", () => {
    for (const bad of ["", "A24", "24-A", "24ABC", "1234567", "../1", "24 A"]) {
      expect(normalizeLotNumber(bad)).toBeNull();
    }
  });
});

describe("SLUG_PATTERN", () => {
  it("accepts kebab-case and rejects others", () => {
    expect(SLUG_PATTERN.test("autumn-house")).toBe(true);
    expect(SLUG_PATTERN.test("Autumn")).toBe(false);
    expect(SLUG_PATTERN.test("a--b")).toBe(false);
    expect(SLUG_PATTERN.test("-a")).toBe(false);
  });
});

describe("parseDecimalToMinor", () => {
  it("parses exact amounts with separators and symbols", () => {
    expect(parseDecimalToMinor("1,250.50", 2)).toBe("125050");
    expect(parseDecimalToMinor("₪1250", 2)).toBe("125000");
    expect(parseDecimalToMinor(" 1250 $", 2)).toBe("125000");
    expect(parseDecimalToMinor("0.1", 2)).toBe("10");
    expect(parseDecimalToMinor("12.50", 0)).toBeNull();
    expect(parseDecimalToMinor("12.00", 0)).toBe("12");
    expect(parseDecimalToMinor("9007199254740993.12", 2)).toBeNull(); // implausibly large
    expect(parseDecimalToMinor("123456789012.34", 2)).toBe("12345678901234");
  });

  it("rejects invalid input", () => {
    for (const bad of ["", "-5", "abc", "1.2.3", "12,34", "1e5", "1.234", "١٢"]) {
      expect(parseDecimalToMinor(bad, 2), bad).toBeNull();
    }
  });
});

describe("bpsToPercent", () => {
  it("formats basis points exactly", () => {
    expect(bpsToPercent(2500)).toBe("25");
    expect(bpsToPercent(1750)).toBe("17.5");
    expect(bpsToPercent(1825)).toBe("18.25");
    expect(bpsToPercent(0)).toBe("0");
  });
});

describe("permissions", () => {
  it("never lets anyone grant OWNER or a role at or above their own", () => {
    expect(canAssignRole("OWNER", "OWNER")).toBe(false);
    expect(canAssignRole("OWNER", "MANAGER")).toBe(true);
    expect(canAssignRole("MANAGER", "MANAGER")).toBe(false);
    expect(canAssignRole("MANAGER", "CATALOG_EDITOR")).toBe(true);
    expect(canAssignRole("CATALOG_EDITOR", "READ_ONLY")).toBe(false);
    expect(canManageMember("MANAGER", "OWNER")).toBe(false);
    expect(canManageMember("OWNER", "MANAGER")).toBe(true);
  });

  it("keeps confidential capabilities away from read-only roles", () => {
    expect(hasPermission("READ_ONLY", "catalog.edit")).toBe(false);
    expect(hasPermission("READ_ONLY", "bidders.review")).toBe(false);
    expect(hasPermission("SUPPORT", "bidders.review")).toBe(true);
    expect(hasPermission("CATALOG_EDITOR", "auction.publish")).toBe(false);
  });
});
