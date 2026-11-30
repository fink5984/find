import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import {
  IMPORT_FIELDS,
  IMPORT_LIMITS,
  normalizeLotNumber,
  parseDecimalToMinor,
  REQUIRED_IMPORT_FIELDS,
  SUPPORTED_CURRENCIES,
  type ImportField,
  type ImportMapping,
  type ImportOptions,
  type ImportPreviewDto,
  type ImportRowIssueDto,
  type ImportSummaryDto,
  type ImportUploadDto,
} from "@find/contracts";
import { type Prisma } from "@find/db";
import { parse as parseCsv } from "csv-parse/sync";
import ExcelJS from "exceljs";
import { conflict, invalid, notFound } from "../../common/errors.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { assertLotLimit } from "../settings/limits.js";
import { SettingsService } from "../settings/settings.service.js";
import type { Actor, HouseContext } from "../identity/guards.js";

/**
 * Header aliases (normalised: lower-case, single spaces, no punctuation). Hebrew and English.
 * A Bidspirit-specific preset will be added once a real sample file is provided — no
 * undocumented format is assumed here.
 */
export const HEADER_ALIASES: Record<ImportField, string[]> = {
  lotNumber: ["lot", "lot number", "lot no", "lot num", "lotnumber", "lot #", "no", "number", "מספר פריט", "מס פריט", "מספר", "פריט", "מס"],
  title: ["title", "name", "item", "item name", "lot title", "כותרת", "שם", "שם הפריט", "שם פריט"],
  subtitle: ["subtitle", "sub title", "כותרת משנה"],
  description: ["description", "desc", "details", "תיאור", "תאור", "פרטים"],
  category: ["category", "categories", "קטגוריה", "קטגוריות"],
  startingPrice: ["starting price", "start price", "opening price", "opening bid", "start", "opening", "price", "מחיר פתיחה", "פתיחה", "מחיר"],
  estimateLow: ["estimate low", "low estimate", "estimate min", "min estimate", "estimate from", "estimate", "הערכה", "הערכה נמוכה", "הערכה מינימום", "הערכה מ", "הערכת שווי"],
  estimateHigh: ["estimate high", "high estimate", "estimate max", "max estimate", "estimate to", "הערכה גבוהה", "הערכה מקסימום", "הערכה עד"],
  reservePrice: ["reserve", "reserve price", "מחיר שמורה", "רזרבה", "מינימום"],
  currency: ["currency", "מטבע"],
  conditionReport: ["condition", "condition report", "מצב", "דוח מצב", "מצב הפריט"],
  provenance: ["provenance", "origin", "מקור", "מקוריות", "היסטוריה"],
  tags: ["tags", "keywords", "תגיות", "מילות מפתח"],
  externalRef: ["sku", "ref", "reference", "external ref", "external id", "inventory", "inventory number", "מקט", "מק ט", "מספר מלאי"],
  internalNotes: ["notes", "internal notes", "internal", "הערות", "הערות פנימיות"],
};

export function normaliseHeader(h: string): string {
  return h
    .toLowerCase()
    .normalize("NFKC")
    .replace(/["'״׳`]/g, "")
    .replace(/[^\p{L}\p{N}#]+/gu, " ")
    .trim();
}

const ALIAS_LOOKUP = new Map<string, ImportField>();
for (const [field, aliases] of Object.entries(HEADER_ALIASES) as [ImportField, string[]][]) {
  for (const a of aliases) if (!ALIAS_LOOKUP.has(normaliseHeader(a))) ALIAS_LOOKUP.set(normaliseHeader(a), field);
}

export function suggestMapping(headers: string[]): ImportMapping {
  const mapping: ImportMapping = {};
  headers.forEach((h, i) => {
    const field = ALIAS_LOOKUP.get(normaliseHeader(h));
    if (field && mapping[field] === undefined) mapping[field] = i;
  });
  return mapping;
}

/** Picks the header row among the first rows: the one matching the most known aliases. */
export function detectHeaderRow(rows: string[][]): number {
  let best = 0;
  let bestScore = 0;
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const score = rows[i]!.filter((c) => ALIAS_LOOKUP.has(normaliseHeader(c))).length;
    if (score > bestScore) {
      best = i;
      bestScore = score;
    }
  }
  return best;
}

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    if ("richText" in value && Array.isArray(value.richText)) return value.richText.map((r) => r.text).join("");
    if ("text" in value && typeof value.text === "string") return value.text;
    if ("result" in value) return cellText(value.result as ExcelJS.CellValue);
    if ("error" in value) return "";
  }
  return String(value);
}

export async function parseSpreadsheet(filename: string, buffer: Buffer): Promise<{ format: "xlsx" | "csv"; rows: string[][] }> {
  const lower = filename.toLowerCase();
  const isZip = buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  if (lower.endsWith(".xlsx") || isZip) {
    if (!isZip) throw invalid("file", "MALFORMED_FILE");
    const wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    } catch {
      throw invalid("file", "MALFORMED_FILE");
    }
    const sheet = wb.worksheets.find((ws) => ws.actualRowCount > 0);
    if (!sheet) throw invalid("file", "EMPTY_FILE");
    const rows: string[][] = [];
    const width = Math.min(sheet.actualColumnCount || sheet.columnCount, 60);
    sheet.eachRow({ includeEmpty: true }, (row, rowNumber) => {
      if (rowNumber > IMPORT_LIMITS.maxRows + 20) return;
      const cells: string[] = [];
      for (let c = 1; c <= width; c++) cells.push(cellText(row.getCell(c).value).trim());
      rows[rowNumber - 1] = cells;
    });
    return { format: "xlsx", rows: Array.from(rows, (r) => r ?? []) };
  }
  if (lower.endsWith(".csv") || lower.endsWith(".txt")) {
    const text = buffer.toString("utf8");
    if (text.includes("\u0000")) throw invalid("file", "MALFORMED_FILE");
    const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
    const delimiter = [",", ";", "\t"].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0]!;
    try {
      const rows = parseCsv(text, { bom: true, delimiter, relax_column_count: true, relax_quotes: true, skip_empty_lines: false, trim: true }) as string[][];
      return { format: "csv", rows };
    } catch {
      throw invalid("file", "MALFORMED_FILE");
    }
  }
  throw invalid("file", "UNSUPPORTED_FILE_TYPE");
}

interface RowResult {
  row: number;
  lotNumber: string;
  title: string;
  data: Omit<Prisma.LotCreateManyInput, "houseId" | "auctionId" | "sortOrder" | "createdById" | "updatedById"> | null;
  issues: ImportRowIssueDto[];
  action: "create" | "update" | "skip" | "error";
  existingLotId?: string;
}

@Injectable()
export class ImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  private async auction(house: HouseContext, slug: string) {
    const a = await this.prisma.client.auction.findFirst({ where: { houseId: house.id, slug }, select: { id: true, currency: true, publicationStatus: true } });
    if (!a) throw notFound("Auction");
    if (a.publicationStatus === "CANCELLED" || a.publicationStatus === "ARCHIVED") throw conflict("AUCTION_LOCKED");
    return a;
  }

  async upload(house: HouseContext, actor: Actor, auctionSlug: string, file: { originalname: string; buffer: Buffer; size: number } | undefined, requestId: string | null): Promise<ImportUploadDto> {
    const a = await this.auction(house, auctionSlug);
    if (!file || !file.buffer?.length) throw invalid("file", "FILE_REQUIRED");
    if (file.size > IMPORT_LIMITS.maxFileBytes) throw invalid("file", "FILE_TOO_LARGE");
    const { format, rows } = await parseSpreadsheet(file.originalname, file.buffer);
    if (!rows.some((r) => r.some((c) => c !== ""))) throw invalid("file", "EMPTY_FILE");
    const headerRowIndex = detectHeaderRow(rows);
    const headers = (rows[headerRowIndex] ?? []).map((h) => h.slice(0, 120));
    const dataRows = rows.slice(headerRowIndex + 1).map((r) => r.map((c) => c.slice(0, 20000)));
    if (dataRows.length > IMPORT_LIMITS.maxRows) throw invalid("file", "TOO_MANY_ROWS");
    const fileHash = createHash("sha256").update(file.buffer).digest("hex");
    const previous = await this.prisma.client.catalogImport.findFirst({ where: { auctionId: a.id, fileHash, status: "COMMITTED" }, orderBy: { createdAt: "desc" }, select: { id: true, committedAt: true } });

    const row = await this.prisma.client.catalogImport.create({
      data: { houseId: house.id, auctionId: a.id, createdById: actor.userId, filename: file.originalname.slice(0, 255), fileHash, format, headerRowIndex, headers, rows: dataRows },
      select: { id: true },
    });
    await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "import.uploaded", targetType: "catalog_import", targetId: row.id, requestId, metadata: { rows: dataRows.length, format } });
    return {
      importId: row.id,
      filename: file.originalname,
      format,
      headerRowIndex,
      headers,
      suggestedMapping: suggestMapping(headers),
      sampleRows: dataRows.filter((r) => r.some((c) => c)).slice(0, 8),
      rowCount: dataRows.length,
      repeatOf: previous ? { importId: previous.id, committedAt: previous.committedAt?.toISOString() ?? null } : null,
    };
  }

  private async loadImport(house: HouseContext, auctionSlug: string, importId: string) {
    const a = await this.auction(house, auctionSlug);
    const imp = await this.prisma.client.catalogImport.findFirst({ where: { id: importId, auctionId: a.id, houseId: house.id } });
    if (!imp) throw notFound("Import");
    return { a, imp };
  }

  private checkMapping(mapping: ImportMapping, headerCount: number): ImportMapping {
    if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) throw invalid("mapping", "INVALID_MAPPING");
    const clean: ImportMapping = {};
    const used = new Set<number>();
    for (const [field, idx] of Object.entries(mapping)) {
      if (!(IMPORT_FIELDS as readonly string[]).includes(field)) throw invalid(`mapping.${field}`, "UNKNOWN_FIELD");
      if (idx === null || idx === undefined) continue;
      if (!Number.isInteger(idx) || idx < 0 || idx >= Math.max(headerCount, 1)) throw invalid(`mapping.${field}`, "INVALID_COLUMN");
      if (used.has(idx)) throw invalid(`mapping.${field}`, "COLUMN_MAPPED_TWICE");
      used.add(idx);
      clean[field as ImportField] = idx;
    }
    for (const req of REQUIRED_IMPORT_FIELDS) if (clean[req] === undefined) throw invalid(`mapping.${req}`, "REQUIRED_FIELD_NOT_MAPPED");
    return clean;
  }

  /** Validates every row against the mapping; nothing is written. */
  private async evaluate(houseId: string, auction: { id: string; currency: string }, rows: string[][], mapping: ImportMapping, options: ImportOptions, headerRowIndex: number): Promise<{ results: RowResult[]; emptyRows: number }> {
    const exponent = 2; // all SUPPORTED_CURRENCIES use two minor digits
    const categories = await this.prisma.client.category.findMany({ select: { id: true, slug: true, nameHe: true, nameEn: true } });
    const catLookup = new Map<string, string>();
    for (const c of categories) for (const k of [c.slug, c.nameHe, c.nameEn]) catLookup.set(normaliseHeader(k), c.id);
    const existing = await this.prisma.client.lot.findMany({ where: { auctionId: auction.id, houseId }, select: { id: true, lotNumber: true, publicationStatus: true } });
    const existingByNumber = new Map(existing.map((l) => [l.lotNumber, l]));

    const get = (r: string[], f: ImportField) => (mapping[f] === undefined || mapping[f] === null ? "" : (r[mapping[f]!] ?? "").trim());
    const seen = new Map<string, number>();
    const results: RowResult[] = [];
    let emptyRows = 0;

    rows.forEach((r, i) => {
      const rowNo = headerRowIndex + 2 + i; // 1-based spreadsheet row
      if (!r.some((c) => c && c.trim())) {
        emptyRows++;
        return;
      }
      const issues: ImportRowIssueDto[] = [];
      const err = (field: ImportField | null, code: string, value?: string) => issues.push({ row: rowNo, field, code, ...(value ? { value: value.slice(0, 80) } : {}) });

      const rawLot = get(r, "lotNumber");
      const lotNumber = normalizeLotNumber(rawLot.replace(/\.0+$/, ""));
      if (!rawLot) err("lotNumber", "REQUIRED");
      else if (!lotNumber) err("lotNumber", "INVALID_LOT_NUMBER", rawLot);

      const title = get(r, "title");
      if (!title) err("title", "REQUIRED");
      else if (title.length > 250) err("title", "TOO_LONG");

      const money = (f: ImportField, required: boolean): bigint | null => {
        const raw = get(r, f);
        if (!raw) {
          if (required) err(f, "REQUIRED");
          return null;
        }
        const minor = parseDecimalToMinor(raw, exponent);
        if (minor === null) {
          err(f, "INVALID_PRICE", raw);
          return null;
        }
        return BigInt(minor);
      };
      const startingPrice = money("startingPrice", true);
      let estimateLow: bigint | null = null;
      let estimateHigh: bigint | null = null;
      const rawLow = get(r, "estimateLow");
      const range = /^(.+?)\s*[-–—]\s*(.+)$/.exec(rawLow);
      if (range && !get(r, "estimateHigh")) {
        // A single "estimate" column like "1,500 – 2,000".
        const lo = parseDecimalToMinor(range[1]!, exponent);
        const hi = parseDecimalToMinor(range[2]!, exponent);
        if (lo === null || hi === null) err("estimateLow", "INVALID_PRICE", rawLow);
        else [estimateLow, estimateHigh] = [BigInt(lo), BigInt(hi)];
      } else {
        estimateLow = money("estimateLow", false);
        estimateHigh = money("estimateHigh", false);
      }
      if (estimateLow !== null && estimateHigh !== null && estimateLow > estimateHigh) err("estimateHigh", "ESTIMATE_RANGE");
      const reserve = money("reservePrice", false);

      const currency = get(r, "currency").toUpperCase();
      if (currency && (!(SUPPORTED_CURRENCIES as readonly string[]).includes(currency) || currency !== auction.currency)) err("currency", "UNSUPPORTED_CURRENCY", currency);

      const rawCategory = get(r, "category");
      let categoryId: string | null = null;
      if (rawCategory) {
        categoryId = catLookup.get(normaliseHeader(rawCategory)) ?? null;
        if (!categoryId) err("category", "INVALID_CATEGORY", rawCategory);
      }

      const tags = get(r, "tags")
        .split(/[,;|]/)
        .map((t) => t.trim())
        .filter(Boolean);
      if (tags.length > 20 || tags.some((t) => t.length > 40)) err("tags", "TOO_MANY_OR_TOO_LONG");
      const externalRef = get(r, "externalRef");
      if (externalRef.length > 100) err("externalRef", "TOO_LONG");
      const subtitle = get(r, "subtitle");
      if (subtitle.length > 250) err("subtitle", "TOO_LONG");

      let action: RowResult["action"] = "create";
      let existingLotId: string | undefined;
      if (lotNumber) {
        const firstRow = seen.get(lotNumber);
        if (firstRow !== undefined) err("lotNumber", "DUPLICATE_IN_FILE", `${lotNumber} (row ${firstRow})`);
        else seen.set(lotNumber, rowNo);
        const ex = existingByNumber.get(lotNumber);
        if (ex) {
          existingLotId = ex.id;
          if (options.onDuplicate === "update_drafts" && ex.publicationStatus === "DRAFT") action = "update";
          else {
            action = "skip";
            issues.push({ row: rowNo, field: "lotNumber", code: ex.publicationStatus === "PUBLISHED" ? "EXISTS_PUBLISHED_NOT_CHANGED" : "EXISTS_SKIPPED", value: lotNumber });
          }
        }
      }
      const hasErrors = issues.some((x) => !x.code.startsWith("EXISTS_"));
      if (hasErrors) action = "error";

      results.push({
        row: rowNo,
        lotNumber: lotNumber ?? rawLot,
        title,
        action,
        existingLotId,
        issues,
        data:
          hasErrors || !lotNumber || startingPrice === null
            ? null
            : {
                lotNumber,
                title,
                subtitle: subtitle || null,
                description: get(r, "description") || null,
                conditionReport: get(r, "conditionReport") || null,
                provenance: get(r, "provenance") || null,
                tags,
                categoryId,
                startingPriceMinor: startingPrice,
                estimateLowMinor: estimateLow,
                estimateHighMinor: estimateHigh,
                reservePriceMinor: reserve,
                internalNotes: get(r, "internalNotes") || null,
                externalRef: externalRef || null,
              },
      });
    });
    return { results, emptyRows };
  }

  async preview(house: HouseContext, auctionSlug: string, importId: string, rawMapping: ImportMapping, options: ImportOptions): Promise<ImportPreviewDto> {
    const { a, imp } = await this.loadImport(house, auctionSlug, importId);
    if (imp.status === "COMMITTED") throw conflict("IMPORT_ALREADY_COMMITTED");
    const headers = imp.headers as string[];
    const mapping = this.checkMapping(rawMapping, headers.length);
    await this.prisma.client.catalogImport.update({ where: { id: imp.id }, data: { mapping, options: { ...options }, status: "MAPPED" } });
    const { results, emptyRows } = await this.evaluate(house.id, a, imp.rows as string[][], mapping, options, imp.headerRowIndex);
    return this.toPreview(imp.id, results, emptyRows, a.currency);
  }

  private toPreview(importId: string, results: RowResult[], emptyRows: number, currency: string): ImportPreviewDto {
    return {
      importId,
      totalRows: results.length + emptyRows,
      emptyRows,
      validRows: results.filter((r) => r.action !== "error").length,
      invalidRows: results.filter((r) => r.action === "error").length,
      newLots: results.filter((r) => r.action === "create").length,
      duplicates: results.filter((r) => r.existingLotId).length,
      willUpdate: results.filter((r) => r.action === "update").length,
      willSkip: results.filter((r) => r.action === "skip").length,
      issues: results.flatMap((r) => r.issues).slice(0, 1000),
      preview: results.slice(0, 50).map((r) => ({
        row: r.row,
        lotNumber: r.lotNumber,
        title: r.title,
        startingPrice: r.data?.startingPriceMinor !== undefined && r.data?.startingPriceMinor !== null ? { amountMinor: String(r.data.startingPriceMinor), currency } : null,
        action: r.action,
      })),
    };
  }

  /**
   * Imports all valid rows in ONE transaction (all-or-nothing for the valid set); invalid rows
   * are reported, never half-written. Existing lots are only changed with onDuplicate=update_drafts
   * and only while they are DRAFT. Never silently overwrites.
   */
  async commit(house: HouseContext, actor: Actor, auctionSlug: string, importId: string, requestId: string | null): Promise<ImportSummaryDto> {
    const { a, imp } = await this.loadImport(house, auctionSlug, importId);
    if (imp.status === "COMMITTED") throw conflict("IMPORT_ALREADY_COMMITTED");
    if (imp.status !== "MAPPED" || !imp.mapping) throw conflict("MAPPING_REQUIRED");
    const options = (imp.options as ImportOptions | null) ?? { onDuplicate: "skip" };
    const { results } = await this.evaluate(house.id, a, imp.rows as string[][], imp.mapping as ImportMapping, options, imp.headerRowIndex);
    const creates = results.filter((r) => r.action === "create" && r.data);
    const updates = results.filter((r) => r.action === "update" && r.data && r.existingLotId);
    await assertLotLimit(this.prisma.client, this.settings, house.id, a.id, creates.length);

    const summary: ImportSummaryDto = {
      importId: imp.id,
      created: 0,
      updated: 0,
      skipped: results.filter((r) => r.action === "skip").length,
      failed: results.filter((r) => r.action === "error").length,
      issues: results.flatMap((r) => r.issues).slice(0, 1000),
    };

    await this.prisma.client.$transaction(
      async (tx) => {
        // Status guard inside the transaction: a concurrent second commit becomes a no-op 409.
        const claimed = await tx.catalogImport.updateMany({ where: { id: imp.id, status: "MAPPED" }, data: { status: "COMMITTED", committedAt: new Date() } });
        if (claimed.count !== 1) throw conflict("IMPORT_ALREADY_COMMITTED");
        const last = await tx.lot.findFirst({ where: { auctionId: a.id }, orderBy: { sortOrder: "desc" }, select: { sortOrder: true } });
        let sort = last?.sortOrder ?? 0;
        if (creates.length) {
          const data = creates.map((r) => ({ ...r.data!, houseId: house.id, auctionId: a.id, sortOrder: (sort += 10), createdById: actor.userId, updatedById: actor.userId }));
          for (let i = 0; i < data.length; i += 500) {
            summary.created += (await tx.lot.createMany({ data: data.slice(i, i + 500) })).count;
          }
        }
        for (const r of updates) {
          const res = await tx.lot.updateMany({ where: { id: r.existingLotId!, houseId: house.id, publicationStatus: "DRAFT" }, data: { ...r.data!, updatedById: actor.userId } });
          summary.updated += res.count;
        }
        await tx.catalogImport.update({ where: { id: imp.id }, data: { summary: { ...summary, issues: summary.issues.length } } });
        await this.audit.record({ actorUserId: actor.userId, houseId: house.id, action: "import.committed", targetType: "catalog_import", targetId: imp.id, requestId, metadata: { created: summary.created, updated: summary.updated, skipped: summary.skipped, failed: summary.failed } }, tx);
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
    return summary;
  }

  async cancel(house: HouseContext, auctionSlug: string, importId: string): Promise<void> {
    const { imp } = await this.loadImport(house, auctionSlug, importId);
    if (imp.status === "COMMITTED") throw conflict("IMPORT_ALREADY_COMMITTED");
    await this.prisma.client.catalogImport.update({ where: { id: imp.id }, data: { status: "CANCELLED", rows: [] } });
  }

  /** Example template with headers in English and a Hebrew instructions sheet. */
  async template(format: "xlsx" | "csv"): Promise<Buffer> {
    const headers = ["Lot", "Title", "Subtitle", "Description", "Category", "Starting price", "Estimate low", "Estimate high", "Reserve", "Currency", "Condition", "Provenance", "Tags", "SKU", "Internal notes"];
    const examples = [
      ["1", "Hand-thrown stoneware vase", "", "Ash glaze, height 34 cm. Signed.", "ceramics-glass", "1200", "1500", "2000", "1000", "ILS", "Light wear", "Private collection, Tel Aviv", "ceramics, 1960s", "INV-1001", "Shelf B2"],
      ["2", "Oil on canvas — landscape", "", "60×80 cm, framed.", "art-design", "4000", "6000", "8000", "", "ILS", "Good", "", "painting", "INV-1002", ""],
      ["2A", "Companion silkscreen print", "", "Edition 12/50.", "maps-prints", "900", "1200", "1600", "", "ILS", "", "", "print", "INV-1003", ""],
    ];
    if (format === "csv") {
      const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
      return Buffer.from("﻿" + [headers, ...examples].map((r) => r.map(esc).join(",")).join("\r\n") + "\r\n", "utf8");
    }
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Catalogue");
    ws.addRow(headers).font = { bold: true };
    for (const r of examples) ws.addRow(r);
    ws.columns.forEach((c) => (c.width = 18));
    const info = wb.addWorksheet("הוראות · Instructions");
    info.views = [{ rightToLeft: true }];
    [
      ["עמודות חובה: Lot, Title, Starting price. מספר פריט: ספרות ועד שתי אותיות (24, 24A)."],
      ["מחירים: מספרים בלבד ביחידות המטבע (1250 או 1,250.50). המטבע חייב להתאים למטבע המכירה."],
      ["Estimate: אפשר עמודה אחת בפורמט 1500-2000 או שתי עמודות נפרדות."],
      ["Category: מזהה (art-design) או שם הקטגוריה בעברית/אנגלית. Tags: מופרדות בפסיקים."],
      ["Reserve ו-Internal notes חסויים ואינם מוצגים לציבור."],
      ["Required columns: Lot, Title, Starting price. Lot numbers: digits + up to two letters (24, 24A)."],
      ["Prices: plain numbers in currency units. Currency (optional) must match the auction currency."],
      ["Reserve and Internal notes are confidential and never shown publicly."],
    ].forEach((r) => info.addRow(r));
    info.getColumn(1).width = 110;
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
}
