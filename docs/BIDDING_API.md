# Bidding API (package 03)

- **Base path:** `/api/v1`.
- **OpenAPI:** `GET /api/docs` (static copy: [api/openapi.json](api/openapi.json)).
- **Contracts:** [`packages/contracts/src/bidding.ts`](../packages/contracts/src/bidding.ts).
- **Money:** `{ amountMinor: "125000", currency: "ILS" }` (integer minor units as a string).
- **Public identifiers:** house slug, auction slug and lot number. Internal ids are returned only to staff.

## Public (no session required)

| Method & path | Returns |
|---|---|
| `GET /houses/{h}/auctions/{a}/bidding` | `AuctionBiddingSnapshotDto`: auction status, `engineEnabled`, auction `sequence`/`stateVersion`, public rules, every public lot's snapshot, `serverTime` |
| `GET /houses/{h}/auctions/{a}/bidding-rules` | `PublicBiddingRulesDto` (increments, allowed bid types, policies; never limits or reserves), or `null` |
| `GET /houses/{h}/auctions/{a}/lots/{n}/bidding` | `LotBiddingSnapshotDto`: status, opening bid, current price, **next minimum bid**, bid count, reserve indicator, accepting flags, outcome, hammer price, `sequence`, `stateVersion` |
| `GET /houses/{h}/auctions/{a}/lots/{n}/bids` | `PublicBidDto[]`, newest first (amount, type DIRECT/AUTOMATIC, source, public sequence, time, `isYou` for the signed-in viewer, `voided`). No identities. |
| `GET /houses/{h}/auctions/{a}/lots/{n}/events?after=N&limit=100` | `PublicEventsPageDto` (`events`, `latestSequence`, `hasMore`) |
| `GET /houses/{h}/auctions/{a}/events?after=N` | Same, for auction-level events |
| `GET /houses/{h}/auctions/{a}/stream` | `text/event-stream` (see AUCTION_EVENTS.md) |

## Bidder (session cookie; the identity is always the session, never the body)

| Method & path | Body | Returns |
|---|---|---|
| `POST /houses/{h}/auctions/{a}/lots/{n}/bids` | `{ amountMinor, currency, idempotencyKey, expectedStateVersion? }` | `BidCommandResultDto` |
| `PUT /houses/{h}/auctions/{a}/lots/{n}/max-bid` | `{ maxAmountMinor, currency, idempotencyKey, kind?: "MAXIMUM"\|"FIXED", expectedStateVersion? }` | `BidCommandResultDto` |
| `POST /houses/{h}/auctions/{a}/lots/{n}/max-bid/cancel` | `{ idempotencyKey }` | `BidCommandResultDto` |
| `GET /houses/{h}/auctions/{a}/lots/{n}/me` | — | `MyLotStatusDto` (leading/outbid/won, **own** maximum, last bid) |
| `GET /houses/{h}/auctions/{a}/me` | — | `MyParticipationDto` (approval, eligibility, limits, exposure committed/available, own lots) |
| `GET /houses/{h}/auctions/{a}/commands/{key}` | — | `CommandLookupDto`: the committed outcome of an earlier command (recovery after a lost response) |
| `GET /houses/{h}/auctions/{a}/me/stream` | — | `text/event-stream`, `bidder-status` notifications |
| `GET /me/bidding/instructions` | — | `MyInstructionDto[]` (own maximum and absentee instructions) |

Absentee and advance bids use the same endpoints while the lot is `PRE_BIDDING`; the server derives the source `ABSENTEE`. `kind: "FIXED"` (an advance bid at exactly that amount) is accepted only while advance bids resolve `AT_OPEN`.

### Command responses

**Accepted** — `200`, a `BidCommandResultDto`:

```json
{ "commandId": "…", "idempotencyKey": "web-…", "commandType": "PLACE_BID", "outcome": "ACCEPTED", "code": null,
  "replayed": false, "lot": { "currentPrice": { "amountMinor": "37500", "currency": "ILS" }, "nextMinimumBid": { … }, "sequence": 14, "stateVersion": 9, … },
  "you": { "leading": true, "outbid": false, "maxBid": null, "lastBid": { … }, … }, "committedAt": "…" }
```

**Business rejection** — durable and idempotent: the standard error envelope plus the committed `result`. The status is 422 (amount/limit), 403 (approval) or 409 (state):

```json
{ "error": { "code": "BID_TOO_LOW", "message": "BID_TOO_LOW", "details": [{ "field": "command", "issue": "BID_TOO_LOW" }], "requestId": "…" },
  "result": { "outcome": "REJECTED", "code": "BID_TOO_LOW", "lot": { "nextMinimumBid": { "amountMinor": "15000", "currency": "ILS" }, … }, "you": { … } } }
```

**Replays** carry the header `Idempotent-Replayed: true` and `replayed: true`. The `committedAt` of a replay is the original's.

**Refused before processing** (nothing stored; a retry is safe):
- 400 `VALIDATION_FAILED` (body shape, key pattern);
- 422 `INVALID_AMOUNT` with issue `PRECISION`/`ZERO`/`NEGATIVE`/`FORMAT`/`TOO_LARGE`;
- 401;
- 404 (unknown or unpublished auction or lot);
- 409 `HISTORICAL_AUCTION_NOT_BIDDABLE`;
- 409 `IDEMPOTENCY_CONFLICT`;
- 429 `RATE_LIMITED`;
- 503 `TEMPORARY_FAILURE`.

### Error codes

| Code | HTTP | When |
|---|---|---|
| `BID_TOO_LOW` | 422 | Below the next minimum (or a maximum below it) |
| `INVALID_AMOUNT` | 422 | Format/precision/zero/negative/too large, off the increment ladder, above the per-bid cap, jump bid when not allowed |
| `INVALID_CURRENCY` | 422 | Not the sale currency |
| `AUCTION_NOT_OPEN` | 409 | Auction not in PRE_BIDDING/OPEN for this kind of bid, or not published |
| `AUCTION_PAUSED` | 409 | Auction paused |
| `LOT_NOT_OPEN` | 409 | Lot QUEUED, or PAUSED |
| `LOT_CLOSED` | 409 | Lot SOLD/UNSOLD/WITHDRAWN/CANCELLED |
| `BIDDER_NOT_APPROVED` | 403 | Not approved (issue: PENDING, REVOKED, NOT_REGISTERED, EMAIL_NOT_VERIFIED…) |
| `BIDDER_SUSPENDED` | 403 | Registration suspended, or account deactivated |
| `BIDDING_LIMIT_EXCEEDED` | 422 | Per-lot or aggregate limit |
| `DUPLICATE_COMMAND` | 409 | The same key is still being processed (not normally reachable: duplicates wait and replay) |
| `IDEMPOTENCY_CONFLICT` | 409 | Same key, different payload |
| `STALE_STATE` | 409 | `expectedStateVersion` no longer current |
| `INVALID_STATE_TRANSITION` | 409 | Operator command not allowed in the current state |
| `HISTORICAL_AUCTION_NOT_BIDDABLE` | 409 | Imported external historical auction |
| `RATE_LIMITED` | 429 | Per-actor or per-IP limit |
| `TEMPORARY_FAILURE` | 503 | Transient database conflict after bounded retries, or overload |
| `ALREADY_LEADING` | 422 | The leader may not bid against themselves |
| `BID_TYPE_NOT_ALLOWED` | 422 | Bid type disabled by the rules |
| `PRE_BID_CUTOFF_PASSED` | 409 | Advance bid at or after the cutoff |
| `INSTRUCTION_NOT_FOUND` | 422 | No active maximum to cancel |
| `INSTRUCTION_CHANGE_NOT_ALLOWED` | 422 | Unchanged, reduction not allowed, cancellation while leading |
| `RULES_LOCKED` | 409 | Prohibited rules change after bidding started |
| `ENGINE_NOT_INITIALIZED` | 409 | The house has not initialised bidding for the sale |

Error details never contain confidential inputs: no other bidders' maximums, no reserve, no internal limits.

## Staff (house members; tenant guard: non-members get 404, missing permission gets 403)

| Method & path | Permission | Purpose |
|---|---|---|
| `GET /manage/houses/{h}/increment-schedules` | catalog.view | List reusable schedules |
| `POST /manage/houses/{h}/increment-schedules` | auction.rules | `{ name, bands: IncrementBandDto[] }`: new immutable schedule |
| `GET /manage/houses/{h}/auctions/{a}/bidding-rules` | catalog.view | `BiddingRulesDto` (current version) |
| `PUT /manage/houses/{h}/auctions/{a}/bidding-rules` | auction.rules | `BiddingRulesInput`: creates version n+1 (see BIDDING_RULES.md §1) |
| `GET /manage/houses/{h}/auctions/{a}/engine` | catalog.view | `ManageAuctionEngineDto`: all lots, awards; reserves, leaders and active maximums only with `bidding.confidential` |
| `POST /manage/houses/{h}/auctions/{a}/engine/commands` | auction.operate (CANCEL: auction.correct) | `{ command: ENABLE_PRE_BIDDING\|START\|PAUSE\|RESUME\|COMPLETE\|CANCEL, idempotencyKey, reason? }` |
| `POST /manage/houses/{h}/auctions/{a}/lots/{n}/engine/commands` | auction.operate (CANCEL/REOPEN/sellBelowReserve: auction.correct) | `{ command: OPEN\|PAUSE\|RESUME\|BEGIN_CLOSING\|CLOSE\|PASS\|WITHDRAW\|CANCEL\|REOPEN, idempotencyKey, reason?, expectedStateVersion?, sellBelowReserve? }` |
| `POST /manage/houses/{h}/auctions/{a}/lots/{n}/corrections` | auction.correct | `{ type: VOID_BID\|VOID_AWARD, bidSequence?, reason (≥5), idempotencyKey }` |
| `GET /manage/houses/{h}/auctions/{a}/engine/events?lot=&after=&limit=` | catalog.view | `StaffAuctionEventDto[]`: all events; `payload.private` only with `bidding.confidential` |
| `GET /manage/houses/{h}/auctions/{a}/engine/stream` | catalog.view | Staff event stream |
| `POST /manage/houses/{h}/registrations/{id}/decision` | bidders.review | Package 02, plus `perLotLimitMinor` (audited; takes the bidder lock) |

Staff command results: `EngineCommandResultDto` (`outcome`, `code`, `runState`, the lot's staff view). Rejections use the same envelope + `result`.

## Platform

| Method & path | Guard | Returns |
|---|---|---|
| `GET /admin/engine/health` | SUPER_ADMIN | Engine metrics, outbox backlog (`pending`, `failed`, `leased`, oldest pending age) and realtime listener state |
