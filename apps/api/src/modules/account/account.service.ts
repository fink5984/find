import { Injectable } from "@nestjs/common";
import {
  lotKey,
  normalizeLotNumber,
  SAVED_SEARCH_LIMIT,
  SLUG_PATTERN,
  type AccountOverviewDto,
  type FavoriteDto,
  type FavoriteMergeResultDto,
  type FavoriteWhen,
  type FollowedHouseDto,
  type LotRefInput,
  type ManagementTasksDto,
  type MyBidDto,
  type MyBidStatus,
  type MyWinDto,
  type PageDto,
  type SavedSearchCriteria,
  type SavedSearchDto,
} from "@find/contracts";
import type { Prisma } from "@find/db";
import { conflict, invalid, notFound } from "../../common/errors.js";
import { skipTake, toPage } from "../../common/pagination.js";
import { PrismaService } from "../../database/prisma.service.js";
import { CatalogMapper, lotSummarySelect, money } from "../catalog/catalog.mapper.js";
import { publicAuctionWhere, publicHouseWhere, publicLotWhere } from "../catalog/visibility.js";

const FAVORITES_MAX = 2000;

const WHEN_FILTER: Record<FavoriteWhen, Prisma.AuctionWhereInput> = {
  all: {},
  upcoming: { runState: { in: ["UPCOMING", "PRE_BIDDING"] }, isExternalHistorical: false },
  live: { runState: { in: ["OPEN", "PAUSED"] } },
  past: { OR: [{ runState: { in: ["CLOSED", "CANCELLED"] } }, { isExternalHistorical: true }] },
};

/**
 * Buyer account (Phase 04.6): favourites, followed houses, saved searches, reminders, my bids and
 * wins, overview counters and the management-entry task counts. Only public lots/auctions are ever
 * returned; another bidder's data never is.
 */
@Injectable()
export class AccountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mapper: CatalogMapper,
  ) {}

  /* ---------------------------- references ---------------------------- */

  /** Resolves a public lot reference; null when it is not (or no longer) publicly visible. */
  async resolveLot(r: LotRefInput): Promise<{ id: string; houseId: string; auctionId: string } | null> {
    const lotNumber = normalizeLotNumber(r.lotNumber);
    if (!lotNumber || !SLUG_PATTERN.test(r.houseSlug) || !SLUG_PATTERN.test(r.auctionSlug)) return null;
    return this.prisma.client.lot.findFirst({
      where: { AND: [publicLotWhere, { lotNumber, auction: { slug: r.auctionSlug, house: { slug: r.houseSlug } } }] },
      select: { id: true, houseId: true, auctionId: true },
    });
  }

  private async resolveAuction(houseSlug: string, auctionSlug: string): Promise<{ id: string; houseId: string; isExternalHistorical: boolean; runState: string }> {
    if (!SLUG_PATTERN.test(houseSlug) || !SLUG_PATTERN.test(auctionSlug)) throw notFound("Auction");
    const a = await this.prisma.client.auction.findFirst({ where: { AND: [publicAuctionWhere, { slug: auctionSlug, house: { slug: houseSlug } }] }, select: { id: true, houseId: true, isExternalHistorical: true, runState: true } });
    if (!a) throw notFound("Auction");
    return a;
  }

  /* ----------------------------- favourites ----------------------------- */

  async favorites(userId: string, q: { page: number; pageSize: number; when: FavoriteWhen }): Promise<PageDto<FavoriteDto>> {
    const where: Prisma.FavoriteLotWhereInput = { userId, lot: { AND: [publicLotWhere, { auction: WHEN_FILTER[q.when] }] } };
    const [total, rows] = await this.prisma.client.$transaction([
      this.prisma.client.favoriteLot.count({ where }),
      this.prisma.client.favoriteLot.findMany({ where, orderBy: [{ createdAt: "desc" }, { lotId: "asc" }], ...skipTake(q.page, q.pageSize), select: { createdAt: true, lot: { select: lotSummarySelect } } }),
    ]);
    return toPage(
      rows.map((r) => {
        const lot = this.mapper.lotSummary(r.lot);
        return { key: lotKey({ houseSlug: lot.house.slug, auctionSlug: lot.auction.slug, lotNumber: lot.lotNumber }), addedAt: r.createdAt.toISOString(), lot };
      }),
      total,
      q.page,
      q.pageSize,
    );
  }

  /** Keys of the user's favourite public lots (optionally within one auction) — for heart toggles. */
  async favoriteKeys(userId: string, auction?: { houseSlug: string; auctionSlug: string }): Promise<string[]> {
    const rows = await this.prisma.client.favoriteLot.findMany({
      where: { userId, lot: { AND: [publicLotWhere, ...(auction ? [{ auction: { slug: auction.auctionSlug, house: { slug: auction.houseSlug } } }] : [])] } },
      select: { lot: { select: { lotNumber: true, auction: { select: { slug: true } }, house: { select: { slug: true } } } } },
      take: FAVORITES_MAX,
    });
    return rows.map((r) => lotKey({ houseSlug: r.lot.house.slug, auctionSlug: r.lot.auction.slug, lotNumber: r.lot.lotNumber }));
  }

  async addFavorite(userId: string, ref: LotRefInput): Promise<{ key: string; created: boolean }> {
    const lot = await this.resolveLot(ref);
    if (!lot) throw notFound("Lot");
    const count = await this.prisma.client.favoriteLot.count({ where: { userId } });
    if (count >= FAVORITES_MAX) throw conflict("FAVORITES_LIMIT");
    const r = await this.prisma.client.favoriteLot.createMany({ data: [{ userId, lotId: lot.id }], skipDuplicates: true });
    return { key: lotKey({ ...ref, lotNumber: normalizeLotNumber(ref.lotNumber)! }), created: r.count === 1 };
  }

  async removeFavorite(userId: string, ref: LotRefInput): Promise<void> {
    const lotNumber = normalizeLotNumber(ref.lotNumber);
    if (!lotNumber) return;
    // Removal works even if the lot is no longer public.
    await this.prisma.client.favoriteLot.deleteMany({ where: { userId, lot: { lotNumber, auction: { slug: ref.auctionSlug, house: { slug: ref.houseSlug } } } } });
  }

  /** Merges guest favourites into the account: no duplicates, unavailable lots dropped, nothing lost. */
  async mergeFavorites(userId: string, refs: LotRefInput[]): Promise<FavoriteMergeResultDto> {
    let added = 0;
    let already = 0;
    let unavailable = 0;
    const existing = await this.prisma.client.favoriteLot.count({ where: { userId } });
    let room = FAVORITES_MAX - existing;
    for (const ref of refs.slice(0, 500)) {
      const lot = await this.resolveLot(ref);
      if (!lot) {
        unavailable++;
        continue;
      }
      if (room <= 0) break;
      const r = await this.prisma.client.favoriteLot.createMany({ data: [{ userId, lotId: lot.id }], skipDuplicates: true });
      if (r.count) {
        added++;
        room--;
      } else already++;
    }
    return { added, alreadyPresent: already, unavailable, keys: await this.favoriteKeys(userId) };
  }

  /* ------------------------------- follows ------------------------------- */

  async following(userId: string): Promise<FollowedHouseDto[]> {
    const rows = await this.prisma.client.houseFollow.findMany({
      where: { userId, house: publicHouseWhere },
      orderBy: { createdAt: "desc" },
      select: { notifyNewAuctions: true, createdAt: true, house: { select: { id: true, slug: true, name: true, logoAsset: { select: { displayKey: true, thumbKey: true, width: true, height: true, status: true } } } } },
    });
    const counts = await this.prisma.client.auction.groupBy({
      by: ["houseId"],
      where: { AND: [publicAuctionWhere, { houseId: { in: rows.map((r) => r.house.id) }, runState: { in: ["UPCOMING", "PRE_BIDDING", "OPEN", "PAUSED"] }, isExternalHistorical: false }] },
      _count: { _all: true },
    });
    const by = new Map(counts.map((c) => [c.houseId, c._count._all]));
    return rows.map((r) => ({
      house: { slug: r.house.slug, name: r.house.name, logo: this.mapper.assetImage(r.house.logoAsset, r.house.name) },
      notifyNewAuctions: r.notifyNewAuctions,
      followedAt: r.createdAt.toISOString(),
      upcomingAuctions: by.get(r.house.id) ?? 0,
    }));
  }

  async follow(userId: string, houseSlug: string, notifyNewAuctions = true): Promise<void> {
    if (!SLUG_PATTERN.test(houseSlug)) throw notFound("House");
    const house = await this.prisma.client.auctionHouse.findFirst({ where: { AND: [publicHouseWhere, { slug: houseSlug }] }, select: { id: true } });
    if (!house) throw notFound("House");
    await this.prisma.client.houseFollow.upsert({ where: { userId_houseId: { userId, houseId: house.id } }, create: { userId, houseId: house.id, notifyNewAuctions }, update: { notifyNewAuctions } });
  }

  async unfollow(userId: string, houseSlug: string): Promise<void> {
    await this.prisma.client.houseFollow.deleteMany({ where: { userId, house: { slug: houseSlug } } });
  }

  async isFollowing(userId: string, houseSlug: string): Promise<boolean> {
    return (await this.prisma.client.houseFollow.count({ where: { userId, house: { slug: houseSlug } } })) > 0;
  }

  /* ---------------------------- saved searches ---------------------------- */

  async searches(userId: string): Promise<SavedSearchDto[]> {
    const rows = await this.prisma.client.savedSearch.findMany({ where: { userId }, orderBy: { createdAt: "desc" } });
    return rows.map((r) => this.searchDto(r));
  }

  async createSearch(userId: string, input: { name: string; criteria: SavedSearchCriteria; alertsEnabled?: boolean }): Promise<SavedSearchDto> {
    const count = await this.prisma.client.savedSearch.count({ where: { userId } });
    if (count >= SAVED_SEARCH_LIMIT) throw conflict("SAVED_SEARCH_LIMIT");
    const row = await this.prisma.client.savedSearch.create({ data: { userId, name: input.name.trim(), criteria: cleanCriteria(input.criteria) as Prisma.InputJsonValue, alertsEnabled: input.alertsEnabled ?? true } });
    return this.searchDto(row);
  }

  async updateSearch(userId: string, id: string, input: { name?: string; criteria?: SavedSearchCriteria; alertsEnabled?: boolean }): Promise<SavedSearchDto> {
    const row = await this.prisma.client.savedSearch.findFirst({ where: { id, userId } });
    if (!row) throw notFound("Saved search");
    const updated = await this.prisma.client.savedSearch.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.criteria ? { criteria: cleanCriteria(input.criteria) as Prisma.InputJsonValue, lastCheckedAt: null } : {}),
        ...(input.alertsEnabled !== undefined ? { alertsEnabled: input.alertsEnabled, ...(input.alertsEnabled && !row.alertsEnabled ? { lastCheckedAt: null } : {}) } : {}),
      },
    });
    return this.searchDto(updated);
  }

  async deleteSearch(userId: string, id: string): Promise<void> {
    const r = await this.prisma.client.savedSearch.deleteMany({ where: { id, userId } });
    if (!r.count) throw notFound("Saved search");
  }

  private searchDto(r: { id: string; name: string; criteria: Prisma.JsonValue; alertsEnabled: boolean; createdAt: Date; updatedAt: Date; lastCheckedAt: Date | null }): SavedSearchDto {
    return { id: r.id, name: r.name, criteria: (r.criteria ?? {}) as SavedSearchCriteria, alertsEnabled: r.alertsEnabled, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(), lastCheckedAt: r.lastCheckedAt?.toISOString() ?? null };
  }

  /* ------------------------------ reminders ------------------------------ */

  async reminder(userId: string, houseSlug: string, auctionSlug: string, on: boolean | null): Promise<{ reminded: boolean }> {
    const a = await this.resolveAuction(houseSlug, auctionSlug);
    if (on === null) return { reminded: (await this.prisma.client.auctionReminder.count({ where: { userId, auctionId: a.id } })) > 0 };
    if (on) {
      if (a.isExternalHistorical || !["UPCOMING", "PRE_BIDDING"].includes(a.runState)) throw conflict("AUCTION_NOT_UPCOMING");
      await this.prisma.client.auctionReminder.createMany({ data: [{ userId, auctionId: a.id }], skipDuplicates: true });
    } else {
      await this.prisma.client.auctionReminder.deleteMany({ where: { userId, auctionId: a.id } });
    }
    return { reminded: on };
  }

  /* ------------------------------ my bids ------------------------------ */

  /** Lots the user has bid on (engine records), newest activity first. Own data only. */
  async myBids(userId: string, q: { page: number; pageSize: number }): Promise<PageDto<MyBidDto>> {
    const grouped = await this.prisma.client.bid.groupBy({
      by: ["lotId"],
      where: { bidderId: userId, voidedByCorrectionId: null, auction: { isSandbox: false } },
      _count: { _all: true },
      _max: { amountMinor: true, acceptedAt: true },
      orderBy: { _max: { acceptedAt: "desc" } },
    });
    const total = grouped.length;
    const pageRows = grouped.slice((q.page - 1) * q.pageSize, q.page * q.pageSize);
    const lotIds = pageRows.map((g) => g.lotId);
    const [lots, instructions] = await Promise.all([
      this.prisma.client.lot.findMany({ where: { AND: [publicLotWhere, { id: { in: lotIds } }] }, select: { ...lotSummarySelect, id: true, biddingState: { select: { currentPriceMinor: true, bidCount: true, outcome: true, leaderBidderId: true } }, awards: { where: { voidedByCorrectionId: null }, select: { winnerBidderId: true } } } }),
      this.prisma.client.proxyInstruction.findMany({ where: { bidderId: userId, lotId: { in: lotIds }, status: "ACTIVE" }, select: { lotId: true, maxMinor: true } }),
    ]);
    const lotBy = new Map(lots.map((l) => [l.id, l]));
    const maxBy = new Map(instructions.map((i) => [i.lotId, i.maxMinor]));
    const items: MyBidDto[] = [];
    for (const g of pageRows) {
      const l = lotBy.get(g.lotId);
      if (!l) continue;
      const summary = this.mapper.lotSummary(l);
      const currency = l.auction.currency;
      const terminal = ["SOLD", "UNSOLD", "WITHDRAWN", "CANCELLED"].includes(l.status);
      const won = l.awards.some((a) => a.winnerBidderId === userId);
      const leading = l.biddingState?.leaderBidderId === userId;
      const status: MyBidStatus = terminal ? (won ? "WON" : l.status === "SOLD" ? "LOST" : l.status === "UNSOLD" ? "NOT_SOLD" : "CLOSED") : leading ? "LEADING" : "OUTBID";
      items.push({
        lot: summary,
        myBidCount: g._count._all,
        myHighestBid: g._max.amountMinor !== null ? money(g._max.amountMinor, currency) : null,
        myMaximum: !terminal && maxBy.get(l.id) != null ? money(maxBy.get(l.id)!, currency) : null,
        currentPrice: l.biddingState?.currentPriceMinor != null ? money(l.biddingState.currentPriceMinor, currency) : null,
        status,
        lastBidAt: g._max.acceptedAt?.toISOString() ?? null,
      });
    }
    return toPage(items, total, q.page, q.pageSize);
  }

  /* ------------------------------ my wins ------------------------------ */

  async myWins(userId: string, q: { page: number; pageSize: number }): Promise<PageDto<MyWinDto>> {
    const where: Prisma.AuctionAwardWhereInput = { winnerBidderId: userId, auction: { isSandbox: false } };
    const [total, rows] = await this.prisma.client.$transaction([
      this.prisma.client.auctionAward.count({ where }),
      this.prisma.client.auctionAward.findMany({
        where,
        orderBy: [{ closedAt: "desc" }, { id: "asc" }],
        ...skipTake(q.page, q.pageSize),
        select: { hammerMinor: true, currency: true, status: true, closedAt: true, voidedByCorrectionId: true, auction: { select: { buyerPremiumBps: true, contactInfo: true, collectionInfo: true } }, lot: { select: lotSummarySelect } },
      }),
    ]);
    return toPage(
      rows.map((r) => {
        const bps = r.auction.buyerPremiumBps ?? 0;
        return {
          lot: this.mapper.lotSummary(r.lot),
          hammer: money(r.hammerMinor, r.currency),
          // Exact integer arithmetic; rounded half-up to the minor unit.
          buyerPremium: bps > 0 ? money((r.hammerMinor * BigInt(bps) + 5000n) / 10000n, r.currency) : null,
          buyerPremiumBps: bps > 0 ? bps : null,
          status: r.voidedByCorrectionId ? "VOIDED" : r.status,
          closedAt: r.closedAt.toISOString(),
          contactInfo: r.auction.contactInfo,
          collectionInfo: r.auction.collectionInfo,
        };
      }),
      total,
      q.page,
      q.pageSize,
    );
  }

  /* ------------------------------ overview ------------------------------ */

  async overview(userId: string): Promise<AccountOverviewDto> {
    const [favorites, unread, activeBids, wins, registrations, following, searches] = await Promise.all([
      this.prisma.client.favoriteLot.count({ where: { userId, lot: publicLotWhere } }),
      this.prisma.client.notification.count({ where: { userId, readAt: null } }),
      this.prisma.client.lotBiddingState.count({ where: { lot: { bids: { some: { bidderId: userId } } }, auction: { isSandbox: false, runState: { in: ["PRE_BIDDING", "OPEN", "PAUSED"] } } } }),
      this.prisma.client.auctionAward.count({ where: { winnerBidderId: userId, voidedByCorrectionId: null, auction: { isSandbox: false } } }),
      this.prisma.client.bidderRegistration.count({ where: { userId } }),
      this.prisma.client.houseFollow.count({ where: { userId } }),
      this.prisma.client.savedSearch.count({ where: { userId } }),
    ]);
    return { favorites, unreadNotifications: unread, activeBids, wins, registrations, following, savedSearches: searches };
  }

  /* ------------------------- management entry tasks ------------------------- */

  async managementTasks(userId: string, platformRole: string): Promise<ManagementTasksDto> {
    const memberships = await this.prisma.client.houseMembership.findMany({ where: { userId, status: "ACTIVE" }, select: { role: true, house: { select: { id: true, slug: true } } } });
    const houses = await Promise.all(
      memberships.map(async (m) => {
        const [pendingRegistrations, openInquiries, draftAuctions, liveSessions] = await Promise.all([
          this.prisma.client.bidderRegistration.count({ where: { houseId: m.house.id, status: "PENDING" } }),
          this.prisma.client.lotInquiry.count({ where: { houseId: m.house.id, status: "NEW" } }),
          this.prisma.client.auction.count({ where: { houseId: m.house.id, publicationStatus: "DRAFT", isSandbox: false } }),
          this.prisma.client.liveSession.count({ where: { houseId: m.house.id, kind: "PRODUCTION", startedAt: { not: null }, completedAt: null } }),
        ]);
        return { houseSlug: m.house.slug, pendingRegistrations, openInquiries, draftAuctions, liveSessions };
      }),
    );
    let platform: ManagementTasksDto["platform"] = null;
    if (platformRole === "SUPER_ADMIN") {
      const [suspendedHouses, failedOutbox, failedEmails] = await Promise.all([
        this.prisma.client.auctionHouse.count({ where: { status: "SUSPENDED" } }),
        this.prisma.client.outboxMessage.count({ where: { status: "FAILED" } }),
        this.prisma.client.outboundEmail.count({ where: { status: "FAILED" } }),
      ]);
      platform = { suspendedHouses, failedOutbox, failedEmails };
    }
    return { houses, platform };
  }
}

/** Keeps only known, bounded, well-formed criteria keys (stored as data, never executed). */
export function cleanCriteria(c: SavedSearchCriteria): SavedSearchCriteria {
  const out: SavedSearchCriteria = {};
  if (typeof c.q === "string" && c.q.trim()) out.q = c.q.trim().slice(0, 100);
  if (typeof c.category === "string" && SLUG_PATTERN.test(c.category)) out.category = c.category;
  if (typeof c.house === "string" && SLUG_PATTERN.test(c.house)) out.house = c.house;
  if (c.when === "upcoming" || c.when === "live" || c.when === "past") out.when = c.when;
  if (typeof c.currency === "string" && /^[A-Z]{3}$/.test(c.currency)) out.currency = c.currency;
  if (typeof c.minPrice === "string" && /^\d{1,13}$/.test(c.minPrice)) out.minPrice = c.minPrice;
  if (typeof c.maxPrice === "string" && /^\d{1,13}$/.test(c.maxPrice)) out.maxPrice = c.maxPrice;
  if (!Object.keys(out).length) throw invalid("criteria", "EMPTY_CRITERIA");
  return out;
}
