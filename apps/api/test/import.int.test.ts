import { type INestApplication } from "@nestjs/common";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { detectHeaderRow, suggestMapping } from "../src/modules/imports/import.service.js";
import { auctionInput, createTestApp, hasTestDb, makeHouse, makeUser, type TestUser } from "./helpers.js";

const csv = (rows: (string | number)[][]) => Buffer.from("﻿" + rows.map((r) => r.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : String(c))).join(",")).join("\r\n"), "utf8");

describe("import header detection (unit)", () => {
  it("finds the header row below a title block and maps Hebrew/English aliases", () => {
    const rows = [["קטלוג מכירה 112"], [""], ["מספר פריט", "כותרת", "תיאור", "מחיר פתיחה", "הערכה", "Category"], ["1", "x", "", "100", "", ""]];
    const idx = detectHeaderRow(rows);
    expect(idx).toBe(2);
    expect(suggestMapping(rows[idx]!)).toEqual({ lotNumber: 0, title: 1, description: 2, startingPrice: 3, estimateLow: 4, category: 5 });
  });
});

describe.skipIf(!hasTestDb)("catalogue import (PostgreSQL)", () => {
  let app: INestApplication;
  let owner: TestUser;
  let base: string;
  let slug: string;

  beforeAll(async () => {
    app = await createTestApp();
    const house = await makeHouse(app, "import");
    owner = await makeUser(app, { tag: "import-owner", houseId: house.id, role: "OWNER" });
    base = `/api/v1/manage/houses/${house.slug}`;
    const a = await owner.client.post(`${base}/auctions`, auctionInput({ title: "Import target" }));
    slug = a.body.slug;
  });
  afterAll(async () => {
    await app?.close();
  });

  const upload = (buf: Buffer, name: string, auction = slug) => owner.client.upload(`${base}/auctions/${auction}/imports`, "file", buf, name);
  const map = (id: string, mapping: Record<string, number>, onDuplicate = "skip", auction = slug) => owner.client.put(`${base}/auctions/${auction}/imports/${id}/mapping`, { mapping, onDuplicate });
  const commit = (id: string, auction = slug) => owner.client.post(`${base}/auctions/${auction}/imports/${id}/commit`, {});

  it("validates every row and reports precise issues without writing anything", async () => {
    const file = csv([
      ["Catalogue export"],
      ["Lot", "Title", "Starting price", "Estimate", "Currency", "Category", "Reserve", "Tags"],
      ["1", "Valid lot", "1,250.50", "1500-2000", "ILS", "art-design", "1000", "a, b"],
      ["2", "", "100", "", "", "", "", ""],
      ["3", "Bad price", "12.345", "", "", "", "", ""],
      ["4", "Wrong currency", "100", "", "USD", "", "", ""],
      ["5", "Bad category", "100", "", "", "nope", "", ""],
      ["", "", "", "", "", "", "", ""],
      ["1", "Duplicate in file", "100", "", "", "", "", ""],
      ["6", "Bad range", "100", "900-100", "", "", "", ""],
      ["X9", "Bad lot number", "100", "", "", "", "", ""],
      ["7", "קערה עברית", "₪800", "", "", "קרמיקה וזכוכית", "", ""],
    ]);
    const up = await upload(file, "catalogue.csv");
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    expect(up.body).toMatchObject({ format: "csv", headerRowIndex: 1, rowCount: 10 });
    expect(up.body.suggestedMapping).toMatchObject({ lotNumber: 0, title: 1, startingPrice: 2, estimateLow: 3, currency: 4, category: 5, reservePrice: 6, tags: 7 });

    const preview = await map(up.body.importId, up.body.suggestedMapping);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const codes = preview.body.issues.map((i: { row: number; code: string }) => `${i.row}:${i.code}`);
    expect(codes).toEqual(expect.arrayContaining(["4:REQUIRED", "5:INVALID_PRICE", "6:UNSUPPORTED_CURRENCY", "7:INVALID_CATEGORY", "9:DUPLICATE_IN_FILE", "10:ESTIMATE_RANGE", "11:INVALID_LOT_NUMBER"]));
    expect(preview.body).toMatchObject({ emptyRows: 1, validRows: 2, newLots: 2, invalidRows: 7 });

    // Nothing written before commit.
    expect((await owner.client.get(`${base}/auctions/${slug}/lots`)).body.total).toBe(0);
    const done = await commit(up.body.importId);
    expect(done.body).toMatchObject({ created: 2, failed: 7 });
    const lots = (await owner.client.get(`${base}/auctions/${slug}/lots`)).body.items;
    expect(lots.map((l: { lotNumber: string }) => l.lotNumber)).toEqual(["1", "7"]);
    expect(lots[0]).toMatchObject({ startingPrice: { amountMinor: "125050" }, estimateLow: { amountMinor: "150000" }, estimateHigh: { amountMinor: "200000" }, reservePrice: { amountMinor: "100000" }, tags: ["a", "b"], publicationStatus: "DRAFT" });
    expect(lots[1].category.slug).toBe("ceramics-glass");
    expect((await commit(up.body.importId)).status).toBe(409); // no double commit
  });

  it("never silently overwrites: duplicates are skipped unless explicitly updating drafts", async () => {
    const file = csv([["Lot", "Title", "Starting price"], ["1", "Changed title", "999"], ["8", "Brand new", "100"]]);
    const up = await upload(file, "again.csv");
    expect(up.body.repeatOf).toBeNull();
    const skip = await map(up.body.importId, { lotNumber: 0, title: 1, startingPrice: 2 });
    expect(skip.body).toMatchObject({ duplicates: 1, willSkip: 1, newLots: 1 });
    await commit(up.body.importId);
    let lot1 = (await owner.client.get(`${base}/auctions/${slug}/lots?q=1`)).body.items.find((l: { lotNumber: string }) => l.lotNumber === "1");
    expect(lot1.title).toBe("Valid lot");

    const up2 = await upload(file, "again.csv");
    expect(up2.body.repeatOf).not.toBeNull(); // identical file already committed
    const upd = await map(up2.body.importId, { lotNumber: 0, title: 1, startingPrice: 2 }, "update_drafts");
    expect(upd.body).toMatchObject({ willUpdate: 2 });
    const res = await commit(up2.body.importId);
    expect(res.body.updated).toBe(2);
    lot1 = (await owner.client.get(`${base}/auctions/${slug}/lots?q=1`)).body.items.find((l: { lotNumber: string }) => l.lotNumber === "1");
    expect(lot1.title).toBe("Changed title");
  });

  it("rejects malformed and unsupported files and incomplete mappings", async () => {
    expect((await upload(Buffer.from("PK\u0003\u0004garbage"), "broken.xlsx")).status).toBe(400);
    expect((await upload(Buffer.from("hello"), "notes.pdf")).status).toBe(400);
    expect((await upload(Buffer.alloc(0), "empty.csv")).status).toBe(400);
    const up = await upload(csv([["Lot", "Title"], ["1", "x"]]), "partial.csv");
    expect((await map(up.body.importId, { lotNumber: 0, title: 1 })).status).toBe(400); // startingPrice missing
    expect((await map(up.body.importId, { lotNumber: 0, title: 0, startingPrice: 1 })).status).toBe(400); // column twice
    expect((await map(up.body.importId, { lotNumber: 0, title: 1, startingPrice: 99 })).status).toBe(400);
  });

  it("imports XLSX files and serves the downloadable templates", async () => {
    const tpl = await owner.client.get(`${base}/imports/template.xlsx`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => cb(null, Buffer.concat(chunks)));
    });
    expect(tpl.status).toBe(200);
    const a = await owner.client.post(`${base}/auctions`, auctionInput({ title: "XLSX target" }));
    const up = await upload(tpl.body as Buffer, "find-catalogue-template.xlsx", a.body.slug);
    expect(up.status).toBe(201);
    expect(up.body.format).toBe("xlsx");
    const preview = await map(up.body.importId, up.body.suggestedMapping, "skip", a.body.slug);
    expect(preview.body).toMatchObject({ validRows: 3, invalidRows: 0 });
    expect((await commit(up.body.importId, a.body.slug)).body.created).toBe(3);
    expect((await owner.client.get(`${base}/imports/template.csv`)).status).toBe(200);
  });

  it("imports 1,200 lots in one transaction", async () => {
    const a = await owner.client.post(`${base}/auctions`, auctionInput({ title: "Large import" }));
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Lots");
    ws.addRow(["Lot", "Title", "Description", "Starting price", "Estimate low", "Estimate high"]);
    for (let i = 1; i <= 1200; i++) ws.addRow([i, `Fictional lot ${i}`, `Description ${i}`, 100 + i, 200 + i, 300 + i]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const t0 = Date.now();
    const up = await upload(buf, "large.xlsx", a.body.slug);
    expect(up.body.rowCount).toBe(1200);
    const p = await map(up.body.importId, up.body.suggestedMapping, "skip", a.body.slug);
    expect(p.body.validRows).toBe(1200);
    const done = await commit(up.body.importId, a.body.slug);
    expect(done.body.created).toBe(1200);
    expect(Date.now() - t0).toBeLessThan(60_000);
    const page = await owner.client.get(`${base}/auctions/${a.body.slug}/lots?pageSize=200&page=6`);
    expect(page.body.total).toBe(1200);
    expect(page.body.items.at(-1).lotNumber).toBe("1200");
  });
});
