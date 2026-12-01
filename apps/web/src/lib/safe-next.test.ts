import { describe, expect, it } from "vitest";
import { safeNext } from "@/components/auth/AuthForms";
import { isManagementPath } from "./urls";

describe("safeNext — post-sign-in destination (no open redirect)", () => {
  it("returns to the page the user started from", () => {
    expect(safeNext("/he/houses/a/auctions/b/lots/12", "he")).toBe("/he/houses/a/auctions/b/lots/12");
    expect(safeNext("/en/lots?q=torah&page=2", "en")).toBe("/en/lots?q=torah&page=2");
    expect(safeNext("/he/management/houses/x", "he")).toBe("/he/management/houses/x");
  });

  it("defaults to the public home page, never the management system", () => {
    expect(safeNext(undefined, "he")).toBe("/he");
    expect(safeNext("", "en")).toBe("/en");
  });

  it("rejects external, protocol-relative, backslash and traversal targets", () => {
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "/he/../../evil", "javascript:alert(1)", "/fr/lots", "/he/x\\y", `/he/${"a".repeat(700)}`]) {
      expect(safeNext(bad, "he")).toBe("/he");
    }
  });

  it("recognises management paths", () => {
    expect(isManagementPath("/he/management")).toBe(true);
    expect(isManagementPath("/en/management/platform/users")).toBe(true);
    expect(isManagementPath("/he/manage")).toBe(false);
    expect(isManagementPath("/he/lots")).toBe(false);
  });
});
