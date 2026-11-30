# Bidding rules (package 03)

These are the supported, versioned bidding policies of a FIND sale. There is deliberately no arbitrary scripting. Every rule is implemented in `apps/api/src/modules/auction-engine/domain/` and covered by unit tests (`domain/domain.test.ts`) and integration tests.

## 1. Rules versions

- The rules of an auction live in `auction_rule_version`, one immutable row per version.
- The engine reads the version that `auction_execution.rule_version_id` points to.
- `PUT /manage/houses/{h}/auctions/{a}/bidding-rules` (permission `auction.rules`) creates version n+1:
  - under the exclusive auction lock, so no command runs against a half-applied change;
  - with an `audit_event`;
  - with a public `BiddingRulesVersioned` event.
- Every accepted bid stores the `rule_version_id` it was accepted under; awards store theirs too.
- Version 1 is created automatically the first time the engine touches an auction. It takes the package-02 increment table and `registrationRequired` from the auction (`approvalRequired`).

**After bidding has started** (any accepted bid or instruction):
- A reason (at least 5 characters) is mandatory.
- These changes are **prohibited** (`409 RULES_LOCKED`) because they would change the meaning of commitments already made:
  - currency;
  - increment schedule;
  - minimum bid;
  - off-increment policy;
  - advance-resolution mode;
  - proxy-reduction policy;
  - aggregate-limit policy;
  - switching approval from required to not required.
- **Permitted** changes apply only to commands accepted after the new version:
  - disabling direct, maximum or absentee bids;
  - jump bids;
  - the pre-bid cutoff;
  - the per-bid cap;
  - reserve visibility;
  - default per-lot limit;
  - cancellation and reopen policies;
  - the reserve override policy.
- **After the auction is CLOSED or CANCELLED** its rules cannot change at all.

| Field | Values (default first) | Meaning |
|---|---|---|
| `currency` | auction currency | The single bidding currency. No conversion. |
| `increments` / `incrementScheduleId` | auction table, otherwise the platform default | See section 2 |
| `minimumBidMinor` | `0` | Absolute floor for the first bid, on top of the lot's starting price |
| `maxBidMinor` | null | Per-bid cap. Larger bids and maximums are `INVALID_AMOUNT` (`ABOVE_MAXIMUM_BID`). |
| `directBids` / `maxBids` / `absenteeBids` | true | Which bid types are accepted. Otherwise `BID_TYPE_NOT_ALLOWED`. |
| `jumpBidsAllowed` | true | When false, a direct bid must equal the next minimum exactly |
| `offIncrementPolicy` | `REJECT` \| `ACCEPT` | Whether direct bids and maximums must lie on the ladder (section 2) |
| `advanceResolution` | `IMMEDIATE` \| `AT_OPEN` | Section 5 |
| `preBidCutoffAt` | null | End of advance bidding, server clock, exclusive |
| `proxyReductionPolicy` | `DISALLOW` \| `ALLOW_ABOVE_PRICE` | Lowering a maximum. Under ALLOW it must stay ≥ the current price (leader) or ≥ the next minimum (others). |
| `proxyCancellationPolicy` | `WHEN_NOT_LEADING` \| `DISALLOW` | Cancelling a maximum |
| `reserveVisibility` | `SHOW_MET` \| `HIDDEN` | Whether "reserve met / not met" is public. The amount never is. |
| `approvalRequired` | auction `registrationRequired` | Section 7 |
| `aggregateLimitPolicy` | `MAX_COMMITMENT` \| `NONE` | Section 8 |
| `defaultPerLotLimitMinor` | null | Per-lot limit when the registration has none |
| `reopenPolicy` | `UNSOLD_ONLY` \| `DISALLOW` | Reopening passed or not-sold lots. A SOLD lot is never reopened. |
| `auctioneerOverridePolicy` | `NONE` \| `RESERVE_OVERRIDE_WITH_AUTHORIZATION` | Section 6 |
| `tiePolicy` | `EARLIEST_SEQUENCE` (fixed) | Section 4 |

## 2. Increments and the price ladder

**Bands.** A schedule is an ordered list of bands. Band *i* covers **[from, to)**: the lower bound is inclusive and the upper bound exclusive. The last band is open-ended (`to = null`).

- Bands must start at 0 and be contiguous: no gaps, no overlaps.
- Increments must be positive.
- There are at most 30 bands.
- These rules are checked by the domain (400 with the exact issue) and again by a deferred database trigger at commit.
- Schedules are immutable; a change creates a new schedule.

**Increment at an amount.** The increment that applies is the one of the band *containing* the amount, so at a boundary the higher band applies. With the platform default ([0,100)→10, [100,500)→25 in major units):

| Current price | Next minimum |
|---|---|
| 90 | 100 |
| 100 | 125 |
| 95 (off-ladder) | 105 |

**Opening bid.** The opening bid is `max(lot starting price, rules.minimumBid)`. When that is 0, it is the first increment instead (a zero bid is never valid).

- The first bid may equal the opening bid: no increment is added to it.
- After an accepted price *p*, the next minimum is `p + increment(p)`.

**Ladder.** The valid amounts of a lot are opening, opening + increment(opening), and so on.
- With `offIncrementPolicy = REJECT`, every direct bid and every maximum must lie on the ladder; otherwise `INVALID_AMOUNT` with issue `OFF_INCREMENT`.
- Because resolution prices are either a runner-up's ceiling plus its increment or a maximum on the ladder, prices then always stay on the ladder (property-tested).
- `isOnLadder` is O(number of bands). Within a band the ladder is an arithmetic progression, and the first point at or beyond the band's end continues with the next band's increment.

**Jump bids.** Any ladder amount ≥ the next minimum is accepted unless `jumpBidsAllowed` is false.

## 3. Direct bids

The bidder submits `amountMinor`, `currency` and an `idempotencyKey`, plus an optional `expectedStateVersion`. The bidder identity always comes from the server-side session.

Inside the transaction the engine checks, in this order:
1. Auction exists and is not historical (`HISTORICAL_AUCTION_NOT_BIDDABLE`) and is published (sandbox auctions excepted).
2. The engine is initialised for the auction (`ENGINE_NOT_INITIALIZED`).
3. The amount is well-formed (`INVALID_AMOUNT`) and in the sale currency (`INVALID_CURRENCY`).
4. `expectedStateVersion`, if given, matches (`STALE_STATE`).
5. Lot and auction state (section 9 of AUCTION_STATE_MACHINE.md):
   - `LOT_CLOSED`;
   - `AUCTION_PAUSED`;
   - `AUCTION_NOT_OPEN`;
   - `LOT_NOT_OPEN`;
   - the advance cutoff (`PRE_BID_CUTOFF_PASSED`).
6. Bid type allowed (`BID_TYPE_NOT_ALLOWED`).
7. Eligibility (`BIDDER_NOT_APPROVED`, `BIDDER_SUSPENDED`).
8. Not the current leader (`ALREADY_LEADING`): nobody bids against themselves. A leader can raise their maximum instead.
9. Amount rules:
   - per-bid cap;
   - ≥ next minimum (`BID_TOO_LOW`);
   - jump policy;
   - ladder.
10. Limits (`BIDDING_LIMIT_EXCEEDED`, section 8).

An accepted direct bid:
- is recorded first, with its own sequence;
- then the competition is resolved (section 4), which may add automatic responses;
- then the leader, price, next minimum, reserve flag, state version, events and outbox are committed atomically.

## 4. Maximum (proxy) bids and the resolution algorithm

A maximum bid (`proxy_instruction`) authorises the engine to bid for the bidder up to `max`. It is **private**: only the owner (`/me` endpoints) and staff with `bidding.confidential` can see it. It never appears in public responses, events, history, errors or logs.

- **Create, raise or lower:** `PUT .../max-bid`. Lowering follows `proxyReductionPolicy`.
- **Cancel:** `POST .../max-bid/cancel` when not leading (`proxyCancellationPolicy`).
- **History:** every change is kept in `proxy_instruction_history`.

**Resolution.** Every competing party is a *contender*. Its *ceiling* is the instruction maximum, the explicit direct-bid amount, or (for a leader without an instruction) its standing price. Its *priority* is the authoritative lot sequence at which that ceiling was established. Client clocks are never used.

```
W  = highest ceiling; ties → lowest priority sequence (earliest)
R  = best of the others (runner-up)
LB = opening                         if no accepted price yet
     current price                   if W already leads   (the price never decreases)
     current price + increment       if W takes the lead
C  = R.ceiling                                   if R.ceiling == W.ceiling (tie, W earlier)
     min(W.ceiling, R.ceiling + increment(R.ceiling))   otherwise
price = max(LB, W.floor, C)          assert price ≤ W.ceiling
```

The resolution is computed in one step; there is no increment-by-increment simulation. It records at most two automatic bids:
1. R's final effort at its ceiling, if that exceeds every amount already on record.
2. W's bid at the resulting price, if that is not already its standing bid.

Every non-winning instruction ends with ceiling ≤ price, so it is set to EXHAUSTED. The explanation (bounds, tie, winner, price) is kept with the command's events for audit.

**Defined outcomes (all tested):**

| Situation | Result |
|---|---|
| One maximum, no competition | Leads at the opening bid, which is not raised to the maximum |
| Two maximums | The higher wins at the lower's maximum + one increment (capped at its own maximum) |
| Three or more | Same rule against the runner-up; all others are exhausted |
| Equal maximums | The earlier instruction (lower sequence) wins at that amount |
| Direct bid below a maximum | The maximum answers with direct + increment |
| Direct bid equal to an earlier maximum | The earlier maximum keeps the lead at that amount |
| Direct bid above a maximum | The direct bidder leads at their amount; the maximum is exhausted |
| Leader raises own maximum | No price change and no public event. Priority moves to the raise (the higher amount is established now). |
| Leader lowers own maximum (where allowed) | Keeps its original priority |
| Maximum below the next minimum | `BID_TOO_LOW` |
| Off-ladder maximum | `REJECT`: `INVALID_AMOUNT`/`OFF_INCREMENT`; `ACCEPT`: allowed, capped at the maximum |

**Guarantees:**
- No accepted price exceeds the payer's authorisation (property test over 800 random command sequences; also a database invariant).
- The leader never outbids itself.
- The result agrees with an independent ladder walk in 3,000 random two-maximum cases.

## 5. Absentee and advance bids

Lots in `PRE_BIDDING` accept advance bids while:
- the auction is `PRE_BIDDING` or `OPEN`;
- `absenteeBids` is enabled;
- the server clock is **strictly before** `preBidCutoffAt` (a bid exactly at the cutoff is rejected).

Advance bids carry source `ABSENTEE`.

**`IMMEDIATE` (default).** Advance direct and maximum bids compete at once, exactly like open bidding: the public price moves before the sale. Opening the lot changes only its status.

**`AT_OPEN`.** Advance bids stay private until the lot opens:
- A direct advance bid is stored as a FIXED instruction (ceiling = floor = amount).
- A maximum is stored as a MAXIMUM instruction.
- Instructions can be updated or cancelled freely until the lot opens. Reductions are allowed while they are still deferred.
- `OPEN` resolves all instructions of eligible bidders in the same transaction as the status change, so they are processed **exactly once**; a second OPEN is an `INVALID_STATE_TRANSITION`.
- Instructions of bidders who are no longer eligible are closed, not executed.

**Package 04.** Absentee instructions are what the Live Auction Studio will execute. They can be read by staff with `bidding.confidential` (`GET /manage/.../engine`, `activeInstructions`).

## 6. Reserve price

- **Storage:** `lot.reserve_price_minor` (package 02), optional, in the auction currency. It is never selected by public queries and never appears in events or logs. The confidential staff view shows it only with `bidding.confidential`.
- **Met:** a reserve is met when a reserve exists and the current price ≥ reserve. No reserve, or a reserve ≤ 0, counts as met.
- **Public indicator:** with `SHOW_MET` the public sees `NO_RESERVE` / `MET` / `NOT_MET` (a `ReserveConditionChanged` event is emitted when it flips). With `HIDDEN` the indicator is null and a reserve-not-met close is published as `UNSOLD`.
- **No price manipulation:** the engine **never raises a price to the reserve and never fabricates a bid**. A lone maximum stays at the opening bid even if it is above the reserve.

**CLOSE decides the outcome:**

| Leader | Reserve met | Result |
|---|---|---|
| Yes | Yes | **SOLD**, with an award |
| Yes | No | **RESERVE_NOT_MET**; lot status UNSOLD, no award |
| No | — | **UNSOLD** |

`PASS` → UNSOLD; `WITHDRAW` → WITHDRAWN; `CANCEL` → CANCELLED.

**Selling below the reserve.** This is an exception that requires all of the following:
- the policy `RESERVE_OVERRIDE_WITH_AUTHORIZATION`;
- permission `auction.correct` (an auctioneer alone is refused);
- a reason;
- `sellBelowReserve: true` on CLOSE.

It creates an award flagged `below_reserve_override` and an `administrative_correction` of type `RESERVE_OVERRIDE`.

## 7. Approval and eligibility

Eligibility comes from the package-02 approval record:

| Situation | Result |
|---|---|
| Approval required | Only `APPROVED` may bid |
| PENDING, INFO_REQUESTED, DECLINED, WITHDRAWN, REVOKED or no registration | `BIDDER_NOT_APPROVED`, with the status as issue |
| SUSPENDED | `BIDDER_SUSPENDED` |
| Approval not required | Any verified, active account may bid unless the registration is SUSPENDED, REVOKED or DECLINED |
| Deactivated account | `BIDDER_SUSPENDED` |
| Unverified e-mail | `BIDDER_NOT_APPROVED` |

**After revocation or suspension:**
- Accepted bids stand and are never erased.
- If the bidder leads, they remain the leader with their standing bid. Staff may void it through a correction.
- Their ACTIVE instructions stop executing at the next resolution that involves them (closed with a private `ProxyInstructionSuspended` event).
- They cannot submit new commands.

**Ordering.** Approval decisions, limit changes and account deactivation take the bidder's lock exclusively. A suspension therefore commits strictly before (and is seen by) or after (and waits for) any command evaluating that bidder. The concurrency suite verifies that no bid of a suspended bidder commits after the suspension.

## 8. Limits and exposure

| Limit | Where | Check |
|---|---|---|
| Per bid | `rules.maxBidMinor` | Each direct bid and maximum |
| Per lot | `bidder_registration.per_lot_limit_minor`, else `rules.defaultPerLotLimitMinor` | The bidder's commitment on that lot |
| Aggregate | `bidder_registration.bidding_limit_minor` (package 02) when `aggregateLimitPolicy = MAX_COMMITMENT` | The bidder's total commitment in the auction |

**Exposure (`MAX_COMMITMENT`)**, per lot of the auction:

```
commitment(lot) = max( maximum of the bidder's ACTIVE instruction,
                       current price if the bidder leads )      for lots PRE_BIDDING/OPEN/PAUSED/CLOSING
                = hammer price                                  for lots SOLD to the bidder
                = 0                                             otherwise (lost, passed, withdrawn, cancelled)
exposure        = Σ commitment(lot)
```

- **No double counting:** taking the per-lot *max* (never bid + maximum) is what prevents it.
- **Why per-bidder serialisation is enough:** automatic bids never exceed the instruction maximum, so only the bidder's **own** commands can raise their exposure. Each such command locks the bidder's `bidder_exposure` row and computes the commitment on other lots *while holding it*; concurrent commands of the same bidder on different lots therefore serialise. Tested: 20 simultaneous maximums on 20 lots against a 4× limit → exactly 4 accepted.
- **Exposure moves automatically:** when a bidder is outbid or their instruction is exhausted their exposure falls (the lost lot counts 0), so nothing has to be "released" explicitly.
- **Operator actions and corrections:** REOPEN and corrections re-check the limits of every bidder whose commitment they raise. They are refused with `BIDDING_LIMIT_EXCEEDED` if a bidder would exceed their limit.
- **Visibility:** the bidder sees their limits, committed amount and available amount at `GET /houses/{h}/auctions/{a}/me`.

`LEADING_ONLY` exposure was rejected: automatic bids would raise a bidder's exposure without their lock, which makes the aggregate limit bypassable.

## 9. Corrections (summary; details in AUCTION_STATE_MACHINE.md)

**`VOID_BID`** (before closure, `auction.correct`):
- The bid is marked void (never deleted).
- The lot is recomputed from the remaining valid bids: highest amount, and among equal amounts the later bid.
- Instructions exhausted at or after the voided bid compete again, under the same resolution rules.

**`VOID_AWARD`** (after closure, `auction.correct`):
- The award is VOIDED and the lot becomes UNSOLD. It is not reopened automatically.
- The correction is flagged `SETTLEMENT_REVIEW_REQUIRED`.

Both record previous and corrected state, actor, reason and an event.
