import type { PrismaClient } from "@find/db";

/**
 * Authoritative invariants of one auction, checked with SQL against the source-of-truth tables.
 * Used by the concurrency/recovery test suites and by the simulator's `verify` command.
 * Returns human-readable problems (empty = all invariants hold).
 */
export async function verifyInvariants(prisma: PrismaClient, auctionId: string): Promise<string[]> {
  const problems: string[] = [];
  const q = async <T>(sql: TemplateStringsArray, ...v: unknown[]) => prisma.$queryRaw<T[]>(sql, ...v);

  // 1. Every bid belongs to an ACCEPTED command; no duplicate (lot, sequence).
  const orphan = await q<{ n: bigint }>`SELECT count(*) AS n FROM bid b JOIN auction_command c ON c.id = b.command_id WHERE b.auction_id = ${auctionId}::uuid AND c.status <> 'ACCEPTED'`;
  if (orphan[0]!.n > 0n) problems.push(`bids of non-accepted commands: ${orphan[0]!.n}`);
  const dup = await q<{ n: bigint }>`SELECT count(*) AS n FROM (SELECT lot_id, lot_sequence FROM bid WHERE auction_id = ${auctionId}::uuid GROUP BY 1, 2 HAVING count(*) > 1) d`;
  if (dup[0]!.n > 0n) problems.push("duplicate bid sequences");

  // 2. Lot state equals the highest valid bid (amount desc, sequence asc) and its bidder.
  const states = await q<{ lot_id: string; price: bigint | null; leader: string | null; bid_count: number; sequence: bigint; public_sequence: bigint; status: string; closed_at: Date | null }>`
    SELECT s.lot_id, s.current_price_minor AS price, s.leader_bidder_id AS leader, s.bid_count, s.sequence, s.public_sequence, l.status::text AS status, s.closed_at
      FROM lot_bidding_state s JOIN lot l ON l.id = s.lot_id WHERE s.auction_id = ${auctionId}::uuid`;
  for (const s of states) {
    const top = await q<{ amount_minor: bigint; bidder_id: string | null; n: bigint }>`
      SELECT amount_minor, bidder_id, (SELECT count(*) FROM bid WHERE lot_id = ${s.lot_id}::uuid AND voided_by_correction_id IS NULL) AS n
        FROM bid WHERE lot_id = ${s.lot_id}::uuid AND voided_by_correction_id IS NULL ORDER BY amount_minor DESC, lot_sequence DESC LIMIT 1`;
    if (top.length === 0) {
      if (s.price !== null) problems.push(`lot ${s.lot_id}: price without bids`);
      continue;
    }
    if (s.price !== top[0]!.amount_minor) problems.push(`lot ${s.lot_id}: price ${s.price} != top bid ${top[0]!.amount_minor}`);
    if (s.leader !== top[0]!.bidder_id) problems.push(`lot ${s.lot_id}: leader mismatch`);
    if (BigInt(s.bid_count) !== top[0]!.n) problems.push(`lot ${s.lot_id}: bid_count ${s.bid_count} != ${top[0]!.n}`);

    // 3. Sequences are contiguous 1..n (all events) and 1..m (public events); outbox has every event.
    const seq = await q<{ n: bigint; max: bigint | null; pub_n: bigint; pub_max: bigint | null; outbox: bigint }>`
      SELECT count(*) AS n, max(sequence) AS max, count(public_sequence) AS pub_n, max(public_sequence) AS pub_max,
             (SELECT count(*) FROM outbox_message o WHERE o.lot_id = ${s.lot_id}::uuid) AS outbox
        FROM auction_event WHERE lot_id = ${s.lot_id}::uuid`;
    const e = seq[0]!;
    if (e.n !== (e.max ?? 0n) || e.max !== s.sequence) problems.push(`lot ${s.lot_id}: event sequence gap (${e.n} events, max ${e.max}, state ${s.sequence})`);
    if (e.pub_n !== (e.pub_max ?? 0n) || (e.pub_max ?? 0n) !== s.public_sequence) problems.push(`lot ${s.lot_id}: public sequence gap`);
    if (e.outbox !== e.n) problems.push(`lot ${s.lot_id}: outbox rows ${e.outbox} != events ${e.n}`);

    // 4. Bid amounts never decrease along the sequence; no bid after closure.
    const order = await q<{ bad: bigint }>`
      SELECT count(*) AS bad FROM (SELECT amount_minor, lag(amount_minor) OVER (ORDER BY lot_sequence) AS prev FROM bid WHERE lot_id = ${s.lot_id}::uuid AND voided_by_correction_id IS NULL) x WHERE prev IS NOT NULL AND amount_minor < prev`;
    if (order[0]!.bad > 0n) problems.push(`lot ${s.lot_id}: decreasing bid amounts`);
    const after = await q<{ n: bigint }>`
      SELECT count(*) AS n FROM bid b WHERE b.lot_id = ${s.lot_id}::uuid AND b.lot_sequence > COALESCE((SELECT min(sequence) FROM auction_event WHERE lot_id = ${s.lot_id}::uuid AND event_type IN ('LotSold', 'LotUnsold', 'LotWithdrawn', 'LotCancelled')), 9223372036854775807)
         AND NOT EXISTS (SELECT 1 FROM auction_event r WHERE r.lot_id = b.lot_id AND r.event_type = 'LotReopened' AND r.sequence < b.lot_sequence)`;
    if (after[0]!.n > 0n) problems.push(`lot ${s.lot_id}: ${after[0]!.n} bid(s) after closure`);

    // 5. Automatic bids never exceed their instruction's maximum.
    const over = await q<{ n: bigint }>`SELECT count(*) AS n FROM bid b JOIN proxy_instruction p ON p.id = b.proxy_instruction_id WHERE b.lot_id = ${s.lot_id}::uuid AND b.amount_minor > p.max_minor`;
    if (over[0]!.n > 0n) problems.push(`lot ${s.lot_id}: automatic bid above maximum`);

    // 6. At most one ACTIVE instruction per bidder (unique index) and only the leader's may exceed the price.
    const live = await q<{ n: bigint }>`SELECT count(*) AS n FROM proxy_instruction WHERE lot_id = ${s.lot_id}::uuid AND status = 'ACTIVE' AND bidder_id IS DISTINCT FROM ${s.leader}::uuid AND max_minor > COALESCE(${s.price}::bigint, 0)`;
    if (["OPEN", "PAUSED", "CLOSING"].includes(s.status) && live[0]!.n > 0n) problems.push(`lot ${s.lot_id}: non-leading instruction above price`);
  }

  // 7. Awards: at most one non-voided per lot; matches the closed state.
  const awards = await q<{ lot_id: string; hammer: bigint; winner: string; n: bigint }>`
    SELECT a.lot_id, a.hammer_minor AS hammer, a.winner_bidder_id AS winner, count(*) OVER (PARTITION BY a.lot_id) AS n FROM auction_award a WHERE a.auction_id = ${auctionId}::uuid AND a.status <> 'VOIDED'`;
  for (const a of awards) {
    if (a.n > 1n) problems.push(`lot ${a.lot_id}: duplicate awards`);
    const s = states.find((x) => x.lot_id === a.lot_id);
    if (!s || s.status !== "SOLD" || s.price !== a.hammer || s.leader !== a.winner) problems.push(`lot ${a.lot_id}: award does not match state`);
  }

  // 8. Aggregate limits: commitment of every limited bidder <= its limit.
  const limited = await q<{ user_id: string; lim: bigint }>`SELECT user_id, bidding_limit_minor AS lim FROM bidder_registration WHERE auction_id = ${auctionId}::uuid AND bidding_limit_minor IS NOT NULL`;
  for (const r of limited) {
    const c = await q<{ total: bigint }>`
      SELECT COALESCE(SUM(GREATEST(COALESCE(pi.max_minor, 0), CASE WHEN s.leader_bidder_id = ${r.user_id}::uuid THEN s.current_price_minor ELSE 0 END)), 0)::bigint AS total
        FROM lot_bidding_state s JOIN lot l ON l.id = s.lot_id
        LEFT JOIN proxy_instruction pi ON pi.lot_id = s.lot_id AND pi.bidder_id = ${r.user_id}::uuid AND pi.status = 'ACTIVE'
       WHERE s.auction_id = ${auctionId}::uuid AND (l.status IN ('PRE_BIDDING','OPEN','PAUSED','CLOSING') OR (l.status = 'SOLD' AND s.leader_bidder_id = ${r.user_id}::uuid))`;
    if (c[0]!.total > r.lim) problems.push(`bidder ${r.user_id}: exposure ${c[0]!.total} > limit ${r.lim}`);
  }

  // 9. Command idempotency: one row per (actor, auction, key) by construction; no PENDING leftovers.
  const pending = await q<{ n: bigint }>`SELECT count(*) AS n FROM auction_command WHERE auction_id = ${auctionId}::uuid AND status = 'PENDING'`;
  if (pending[0]!.n > 0n) problems.push("commands left PENDING");
  return problems;
}
