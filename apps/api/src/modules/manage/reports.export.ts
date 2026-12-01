/**
 * Phase 04.7: CSV exports of house data (catalogue with results, operational results, bidder
 * registrations). Rules:
 *  - only the requesting house's data (the controller resolves the house via HouseAccessGuard);
 *  - money as exact decimal strings next to an explicit currency column, never summed across
 *    currencies and never converted;
 *  - operational FIND results and imported historical results are labelled separately;
 *  - cells that a spreadsheet would execute (=, +, -, @, tab, CR) are neutralised.
 */
import { Injectable } from "@nestjs/common";
import { minorToDecimalString } from "@find/contracts";
import { type Prisma } from "@find/db";
import { notFound } from "../../common/errors.js";
import { PrismaService } from "../../database/prisma.service.js";

type Cell = string | number | null | undefined;

const exponents = new Map<string, number>();
function exponent(currency: string): number {
  let e = exponents.get(currency);
  if (e === undefined) {
    e = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
    exponents.set(currency, e);
  }
  return e;
}

export function money(minor: bigint | null | undefined, currency: string): string {
  return minor === null || minor === undefined ? "" : minorToDecimalString(minor.toString(), exponent(currency));
}

function cell(v: Cell): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  // Formula injection: a leading =, +, -, @ (or tab/CR) would be evaluated by spreadsheet software.
  // Plain negative numbers are not produced by these exports, so every such cell is quoted as text.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** RFC 4180 CSV with a UTF-8 BOM (Hebrew opens correctly in Excel) and CRLF line ends. */
export function toCsv(header: string[], rows: Cell[][]): string {
  return `\uFEFF${[header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;
}

const MAX_ROWS = 20_000;

@Injectable()
export class ReportsExportService {
  constructor(private readonly prisma: PrismaService) {}

  private async auction(houseId: string, slug: string) {
    const a = await this.prisma.client.auction.findFirst({ where: { houseId, slug }, select: { id: true, slug: true, title: true, currency: true, isExternalHistorical: true } });
    if (!a) throw notFound("Auction");
    return a;
  }

  /** Every lot of one sale with its opening price, estimate and result (FIND award or imported). */
  async catalogue(houseId: string, auctionSlug: string): Promise<{ filename: string; csv: string }> {
    const a = await this.auction(houseId, auctionSlug);
    const lots = await this.prisma.client.lot.findMany({
      where: { houseId, auctionId: a.id },
      orderBy: { sortOrder: "asc" },
      take: MAX_ROWS,
      select: {
        lotNumber: true,
        title: true,
        publicationStatus: true,
        status: true,
        resultStatus: true,
        soldPriceMinor: true,
        startingPriceMinor: true,
        estimateLowMinor: true,
        estimateHighMinor: true,
        category: { select: { slug: true } },
        _count: { select: { images: true } },
        awards: { where: { status: { not: "VOIDED" } }, select: { hammerMinor: true, currency: true, status: true }, take: 1 },
      },
    });
    const header = ["lot_number", "title", "category", "publication", "lot_status", "currency", "opening_price", "estimate_low", "estimate_high", "result", "price", "price_source", "images"];
    const rows = lots.map((l) => {
      const award = l.awards[0];
      const result = award ? "SOLD" : (l.resultStatus ?? (["SOLD", "UNSOLD", "WITHDRAWN"].includes(l.status) ? l.status : ""));
      const price = award ? money(award.hammerMinor, award.currency) : money(l.soldPriceMinor, a.currency);
      const source = award ? "FIND_AWARD" : l.soldPriceMinor !== null ? (a.isExternalHistorical ? "IMPORTED_HISTORICAL" : "RECORDED") : "";
      return [l.lotNumber, l.title, l.category?.slug, l.publicationStatus, l.status, award?.currency ?? a.currency, money(l.startingPriceMinor, a.currency), money(l.estimateLowMinor, a.currency), money(l.estimateHighMinor, a.currency), result, price, source, l._count.images];
    });
    return { filename: `catalogue-${a.slug}.csv`, csv: toCsv(header, rows) };
  }

  /** Operational awards (engine results) — not settlement, no payment data. */
  async results(houseId: string, auctionSlug?: string): Promise<{ filename: string; csv: string }> {
    const where: Prisma.AuctionAwardWhereInput = { houseId, auction: { isSandbox: false, ...(auctionSlug ? { slug: auctionSlug } : {}) } };
    const rows = await this.prisma.client.auctionAward.findMany({
      where,
      orderBy: [{ closedAt: "desc" }, { id: "asc" }],
      take: MAX_ROWS,
      select: { hammerMinor: true, currency: true, status: true, closedAt: true, lot: { select: { lotNumber: true, title: true } }, auction: { select: { slug: true, title: true } } },
    });
    const header = ["auction_slug", "auction_title", "lot_number", "lot_title", "currency", "hammer_price", "award_status", "closed_at_utc"];
    const data = rows.map((r) => [r.auction.slug, r.auction.title, r.lot.lotNumber, r.lot.title, r.currency, money(r.hammerMinor, r.currency), r.status, r.closedAt.toISOString()]);
    return { filename: `results${auctionSlug ? `-${auctionSlug}` : ""}.csv`, csv: toCsv(header, data) };
  }

  /** Bidder registrations of the house (requires the bidder-management permission). */
  async registrations(houseId: string, auctionSlug?: string): Promise<{ filename: string; csv: string }> {
    const rows = await this.prisma.client.bidderRegistration.findMany({
      where: { houseId, auction: { isSandbox: false, ...(auctionSlug ? { slug: auctionSlug } : {}) } },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      take: MAX_ROWS,
      select: { status: true, createdAt: true, decidedAt: true, user: { select: { name: true, email: true } }, auction: { select: { slug: true, title: true } } },
    });
    const header = ["auction_slug", "auction_title", "name", "email", "status", "requested_at_utc", "decided_at_utc"];
    const data = rows.map((r) => [r.auction.slug, r.auction.title, r.user.name, r.user.email, r.status, r.createdAt.toISOString(), r.decidedAt?.toISOString() ?? ""]);
    return { filename: `registrations${auctionSlug ? `-${auctionSlug}` : ""}.csv`, csv: toCsv(header, data) };
  }
}
