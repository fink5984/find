import "reflect-metadata";
import { PAGINATION } from "@find/contracts";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { AuctionListQueryDto, LotSearchQueryDto } from "./dto/catalog-query.dto.js";
import { escapeLike } from "./visibility.js";
import { money, publicStatus } from "./catalog.mapper.js";

async function check<T extends object>(cls: new () => T, plain: Record<string, unknown>) {
  const dto = plainToInstance(cls, plain);
  const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
  return { dto, fields: errors.map((e) => e.property) };
}

describe("LotSearchQueryDto", () => {
  it("applies defaults", async () => {
    const { dto, fields } = await check(LotSearchQueryDto, {});
    expect(fields).toEqual([]);
    expect(dto).toMatchObject({ page: 1, pageSize: PAGINATION.defaultPageSize, sort: "catalog", when: "all" });
  });

  it("coerces numeric strings and trims q (blank q becomes undefined)", async () => {
    const { dto, fields } = await check(LotSearchQueryDto, { page: "3", pageSize: "12", q: "  vase  " });
    expect(fields).toEqual([]);
    expect(dto).toMatchObject({ page: 3, pageSize: 12, q: "vase" });
    expect((await check(LotSearchQueryDto, { q: "   " })).dto.q).toBeUndefined();
  });

  it.each([
    [{ page: "0" }, "page"],
    [{ page: "501" }, "page"],
    [{ page: "1.5" }, "page"],
    [{ page: "abc" }, "page"],
    [{ pageSize: "0" }, "pageSize"],
    [{ pageSize: String(PAGINATION.maxPageSize + 1) }, "pageSize"],
    [{ sort: "id; drop table lot" }, "sort"],
    [{ when: "tomorrow" }, "when"],
    [{ category: "Art Design" }, "category"],
    [{ house: "../etc" }, "house"],
    [{ q: "x".repeat(101) }, "q"],
    [{ q: ["a", "b"] }, "q"],
    [{ unexpected: "1" }, "unexpected"],
  ])("rejects %j", async (plain, field) => {
    const { fields } = await check(LotSearchQueryDto, plain);
    expect(fields).toContain(field);
  });
});

describe("AuctionListQueryDto", () => {
  it("defaults to upcoming, soonest first", async () => {
    const { dto } = await check(AuctionListQueryDto, {});
    expect(dto).toMatchObject({ when: "upcoming", sort: "starts_soon" });
  });
});

describe("escapeLike", () => {
  it("escapes LIKE wildcards and backslashes", () => {
    expect(escapeLike("100%_\\x")).toBe("100\\%\\_\\\\x");
    expect(escapeLike("קרמיקה")).toBe("קרמיקה");
  });
});

describe("mapper safety", () => {
  it("serialises bigint money exactly as a string", () => {
    expect(money(9007199254740993n, "USD")).toEqual({ amountMinor: "9007199254740993", currency: "USD" });
  });

  it("derives the public status and refuses non-public auctions", () => {
    expect(publicStatus("PUBLISHED", "OPEN")).toBe("OPEN");
    expect(publicStatus("PUBLISHED", "UPCOMING")).toBe("PUBLISHED");
    expect(publicStatus("PUBLISHED", "CLOSED")).toBe("CLOSED");
    for (const hidden of ["DRAFT", "SCHEDULED", "CANCELLED", "ARCHIVED"]) {
      expect(() => publicStatus(hidden, "UPCOMING")).toThrow();
    }
  });
});
