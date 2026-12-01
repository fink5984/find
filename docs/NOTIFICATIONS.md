# Notifications (Phase 04.6)

One notification system for the whole platform (`apps/api/src/modules/account`).

## Sources: only real events

| Notification | Source |
|---|---|
| `BID_ACCEPTED`, `OUTBID`, `LEADING_AGAIN`, `LOT_WON` | engine `auction_event`: `BidAccepted`, `LeadingBidderChanged` (private payload: new/previous leader), `AwardCreated` |
| `AUCTION_STARTED`, `AUCTION_CANCELLED` | engine `AuctionStarted` / `AuctionCancelled` → approved bidders, reminder holders, favouriters |
| `FAVORITE_LOT_SOON` | engine `LotOpened` → favourites within the next 3 catalogue positions |
| `REGISTRATION_APPROVED` / `_DECLINED` / `_UPDATED` | `bidder_registration_event` |
| `FOLLOWED_HOUSE_NEW_AUCTION` | `auction_publication_event` → `PUBLISHED`, followers with "notify new auctions" |
| `AUCTION_POSTPONED` | audit event `auction.rescheduled` (a published sale moved to a later start) |
| `AUCTION_STARTING_SOON` | scheduled: start within the next hour, once per scheduled start |
| `SAVED_SEARCH_MATCH` | scheduled: public lots published since the last check (≥ 15 min apart; the first check only sets a baseline) |
| `INQUIRY_ANSWERED` | the house answers a lot question |

`LEADING_AGAIN` is decided from the lot's event history before the event (was this bidder a
previous leader?), so replays always give the same answer.

## Exactly-once effect

- **Projector** (`notification-projector.ts`): one transaction per batch.
  - Locks the source cursor row (`notification_cursor`, `FOR UPDATE`), reads events in `(occurred_at, id)` order, inserts notifications and advances the cursor, then commits.
  - A crash replays the batch.
  - On first start a cursor begins "now": history is never replayed into notifications.
- **Dedupe:** `UNIQUE (user_id, dedupe_key)` and `INSERT … ON CONFLICT DO NOTHING`. The key is derived from the source event (e.g. `outbid:<event id>`, `won:<lot>:<award>`).
- **Tested:** a forced replay of the last hour creates no duplicates (`account.int.test.ts`).

## Channels and preferences

- **In-app:** the notification centre (`/account/notifications`) and the header bell (unread count, polled every 30 s while the tab is visible).
- **Email:** the notification row is the email queue (`email_status` NONE / PENDING / SENT / FAILED / SKIPPED).
  - The job claims due rows with `FOR UPDATE SKIP LOCKED` and a lease, then sends.
  - Failures retry with exponential backoff (max 5 attempts).
  - Bilingual plain-text template `notification`.
- **Live room:** in-session toasts and sounds (Phase 04) with independent mute; the live-room sound preference is stored per user.
- **Preferences** (`/account/settings#notifications`):
  - Per type, in-app and email.
  - Defaults: everything in-app; email for outbid, won, starting soon, postponed, cancelled, new auction of a followed house, saved-search match and inquiry answered.
  - Marketing consent is a separate flag, off by default; operational notifications never depend on it.
  - A type switched off in both channels is not recorded at all.
- **Extension points:**
  - Push, WhatsApp or SMS become further delivery states on the same rows, with their own job. No provider is connected.

## Jobs

`NotificationJobs` (every ≤ 5 s): project events → starting-soon → saved searches → email
delivery. Safe on several API instances (row locks, SKIP LOCKED, unique keys). Status is kept for
system health.
