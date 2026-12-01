import { databaseNameFromUrl, type PrismaClient } from "@find/db";

const HOUSE_PREFIXES = ["t-", "e2e-", "sim-"];
const USER_DOMAINS = ["@test.example", "@e2e.example", "@sim.example"];

/**
 * Removes data created by earlier runs of the automated suites in the DEDICATED test database:
 * integration ("t-" houses, @test.example users), e2e workflow ("e2e-" houses, @e2e.example
 * users) and simulator ("sim-" houses, @sim.example users). Seed fixtures are never touched.
 * Refuses any database whose name does not contain "test".
 */
export async function removeTestData(prisma: PrismaClient, databaseUrl: string): Promise<void> {
  const name = databaseNameFromUrl(databaseUrl) ?? "";
  if (!name.includes("test")) throw new Error(`Refusing to clean database "${name}": its name must contain "test".`);
  const houses = (await prisma.auctionHouse.findMany({ where: { OR: HOUSE_PREFIXES.map((p) => ({ slug: { startsWith: p } })) }, select: { id: true } })).map((h) => h.id);
  const users = (await prisma.user.findMany({ where: { OR: USER_DOMAINS.map((d) => ({ email: { endsWith: d } })) }, select: { id: true } })).map((u) => u.id);
  await prisma.$transaction(
    async (tx) => {
      const houseOrUser = { OR: [{ houseId: { in: houses } }, { userId: { in: users } }] };
      await tx.bidderRegistrationEvent.deleteMany({ where: { registration: houseOrUser } });
      await tx.bidderRegistration.deleteMany({ where: houseOrUser });
      if (houses.length) {
        const h = { houseId: { in: houses } };
        // Package 03 engine rows of test houses. Append-only tables refuse DELETE unless the
        // maintenance-purge flag is set for this transaction (test database only).
        await tx.$executeRawUnsafe("SET LOCAL find.maintenance_purge = 'on'");
        for (const table of [
          // Phase 04.6 rows that reference test houses / their lots.
          "lot_inquiry",
          "broadcast_usage_sample",
          // Package 04 live studio rows (children first).
          "live_session_event",
          "broadcast_access_grant",
          "broadcast_recording",
          "broadcast_session",
          "hall_display_access",
          "live_phone_assignment",
          "live_paddle",
          "live_queue_entry",
          "live_operator_lease",
          "live_session_staff",
          "live_session",
          // Package 04.5 house-scoped settings, commission agreements and featured content.
          "setting_change",
          "house_setting",
          "commission_agreement",
          "featured_item",
          "outbox_message",
          "auction_award",
          "lot_bidding_state",
          "bid",
          "administrative_correction",
          "proxy_instruction_history",
          "proxy_instruction",
          "auction_event",
          "bidder_exposure",
          "auction_execution",
          "auction_rule_version",
          "bid_increment_band",
          "bid_increment_schedule",
          "auction_command",
        ]) {
          await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE house_id = ANY($1::uuid[])`, houses);
        }
        await tx.lotImage.deleteMany({ where: h });
        await tx.lot.deleteMany({ where: h });
        await tx.catalogImport.deleteMany({ where: h });
        await tx.auctionPublicationEvent.deleteMany({ where: h });
        await tx.auction.deleteMany({ where: h });
        await tx.mediaAsset.deleteMany({ where: h });
        await tx.houseInvitation.deleteMany({ where: h });
        await tx.houseMembership.deleteMany({ where: h });
        await tx.auctionHouse.deleteMany({ where: { id: { in: houses } } });
      }
      if (users.length) {
        await tx.houseMembership.deleteMany({ where: { userId: { in: users } } });
        await tx.user.deleteMany({ where: { id: { in: users } } });
      }
      await tx.outboundEmail.deleteMany({ where: { OR: USER_DOMAINS.map((d) => ({ toAddress: { endsWith: d } })) } });
      // Import tracking rows written by the historical-import integration tests.
      await tx.historicalImportJob.deleteMany({ where: { sourceProvider: "test-feed" } });
    },
    { timeout: 120_000 },
  );
}
