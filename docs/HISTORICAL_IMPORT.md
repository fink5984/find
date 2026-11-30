# Historical auction import (Phase 02.5)

FIND can import completed auctions of selected auction houses from an external source. The imported records go into the **existing** entities (house → auction → lot → images), so the existing pages display them like any other closed auction. There is no separate interface or design. Source information is kept internally and is never exposed in the public API.

## Targets and rights

| House | Source code | FIND slug | Rights (`config/historical-import.json`) |
|---|---|---|---|
| Tiferet (תפארת) | `tiferet` | `tiferet` | `AUTHORIZED` (text, images, public display) |
| Genazym (גנזים) | `genazym` | `genazym` | `AUTHORIZED` (text, images, public display) |
| Torah Auctions (תורה) | `torahauctions` | `torah-auctions` | `UNVERIFIED`: nothing is imported |

- **Rights are a business decision, recorded by people.** Content is persisted only for a house whose rights are `AUTHORIZED` and carry a `reference` saying where the permission is documented.
- **What each flag controls:**
  - `allowText`: texts may be stored.
  - `allowImages`: images may be copied to object storage.
  - `allowPublish`: the records may be publicly visible.
- **Safeguards in code:**
  - The public-visibility filter hides every imported house that is not `AUTHORIZED` (`catalog/visibility.ts`).
  - The publication check reports `RIGHTS_NOT_AUTHORIZED`.
- **The source's own terms:** the Bidspirit sites and the houses' sites state "All rights reserved". Genazym's terms say the catalogue is intended for potential buyers. The feed is a technical access channel, not a licence. The current authorizations rest on the project owner's confirmation (2026-11-30). Keep the underlying permission documented.

## Source and retrieval

- **Adapter:** `BidspiritFeedAdapter` reads Bidspirit's public, read-only feed for crawlers (`https://ai.bidspirit.com/llms.txt`).
  - One JSON document per house listing.
  - One JSON document per catalogue: the header plus every visible lot, with texts per language, prices, the sold flag and sold price, and image URLs.
  - ETag support.
  - No HTML is parsed. No authentication, CAPTCHA or access control is involved.
- **Other providers:** add one by implementing `SourceAdapter` (`types.ts`) and its normalization.
- **Sold price:** the source does not say whether its "sold price" includes the buyer's premium. It is stored as `sold_price_minor` with `sold_price_basis = UNSPECIFIED` and is never relabelled as a hammer price.
- **Text the source generated with AI:** the source's `aiDescription` (image descriptions it generated with AI) is **not** imported.

## Architecture (`apps/api/src/modules/historical-import/`)

| File | Role |
|---|---|
| `config.ts` | Targets, rights and tuning |
| `bidspirit-feed.adapter.ts` | Retrieval only |
| `safe-http.ts` | Outbound HTTP (see the list below) |
| `normalize.ts` | Pure mapping (see the list below) |
| `category-mapper.ts` | Conservative mapping onto existing categories (see the list below) |
| `persist.ts` | Upserts by source identity (see the list below) |
| `media-importer.ts` | Download, validation (actual bytes), dedup, storage (see the list below) |
| `runner.ts` | Discovery manifest, dry run, import, resume, retries, graceful stop (SIGINT/SIGTERM) |
| `jobs.ts` | Tracking in `historical_import_job` / `historical_import_issue` |
| `maintenance.ts` | Verify, report, rollback, demo cleanup |
| `cli/historical-import.ts` | The `pnpm import:historical` command |

- **`safe-http.ts`:**
  - https only, on approved hosts.
  - IP validated at connect time (DNS rebinding).
  - Every redirect re-validated.
  - Size cap.
  - Timeouts and retries with exponential backoff that honour `Retry-After`.
  - Per-host pacing.
- **`normalize.ts`:**
  - Exact minor units, never floats.
  - The house timezone is applied to the source's local date and time.
  - Texts are sanitized (markup and control characters removed, paragraphs kept) and never rewritten.
  - Results are mapped explicitly (see below).
- **`category-mapper.ts`:**
  - Hebrew and English variants are normalized, so different spellings are not counted as different categories.
  - Ambiguous categories stay uncategorized. The original category is kept.
- **`persist.ts`:**
  - Upserts by source identity, with unique keys on (provider, house, auction, lot).
  - Records whose hash is unchanged are skipped.
  - The auction header and each batch of lots commit separately.
- **`media-importer.ts`:**
  - The original goes to private storage (`originals/…`). WebP display and thumbnail derivatives go to public storage (`u/…`).
  - One asset per (house, source URL).
  - An image with the same SHA-256 already stored in the house is reused.
  - JPEG, PNG, WebP and GIF are accepted. For an animated GIF the display is a static first frame.

### Field mapping (main fields)

- **Auction:**
  - `runState = CLOSED` permanently. A DB CHECK constraint enforces it, and registration and bidding are refused.
  - Published when allowed.
  - Original date and time in the house timezone.
  - Number: "17" with part 1/2 becomes `17-1` / `17-2` (separate sessions stay separate auctions).
  - Buyer's premium in basis points (bps).
- **Lot:**
  - Lot number as published (`24A` is supported).
  - Title: when the source has no title, the first line of the description is used (marked `titleDerived`).
  - Description, condition report, tags.
  - Opening price and estimates.
  - `external_ref` = the house's internal number.
- **Result:**
  - `sold:true` → `SOLD`, with the price if published.
  - `sold:false` after the sale ended → `UNSOLD`.
  - `removedFromAuction` → `WITHDRAWN`.
  - Anything else → `RESULT_UNKNOWN`.
  - A missing price never turns into "unsold", and no price is ever inferred.
- **Not imported:** bidders, bid histories, invoices, reserves.
- **Source data:** the original texts per language, the raw number, the source category, image URLs and fields without a mapping are kept in `source_content` (internal only).
- **Not representable:** a lot number that is not FIND format (for example a lone `A`) is reported as `LOT_NUMBER_UNSUPPORTED` and skipped. It is never renumbered.

## Commands

All writing commands require `--target development` (= `IMPORT_TARGET`). Progress is printed to stdout. Structured logs go to stderr.

```powershell
pnpm import:historical discover --house all              # manifest → .local/historical-import/manifest.json
pnpm import:historical dry-run --house tiferet           # validate everything, writes nothing (tracking only)
pnpm import:historical import --house tiferet --auction 82637 --target development   # one auction
pnpm import:historical import --house genazym --target development                   # whole house
pnpm import:historical import --house all --target development                       # every authorized house
pnpm import:historical resume --batch <id> --target development        # continue after an interruption
pnpm import:historical retry-failed --batch <id> --target development  # re-import failed auctions/lots
pnpm import:historical retry-images --batch <id> --target development  # re-download failed images
pnpm import:historical verify                                          # compare the DB with the manifest
pnpm import:historical report                                          # measured per-house report
pnpm import:historical status                                          # recent jobs
pnpm import:historical rollback --batch <id> --target development [--yes]
pnpm import:historical cleanup-preview
pnpm import:historical cleanup --target development --yes [--include-user-content]
```

- **Tuning options:** `--concurrency`, `--image-concurrency`, `--batch-size`, `--request-interval`.
- **Rollback:** previews first. With `--yes` it writes a backup to `.local/historical-import/backups/`, then removes only the rows whose last write came from that batch.
- **Demo cleanup:** removes only rows identified by the seed's fixture keys (`DEMO_FIXTURE_KEYS`). It refuses to run when:
  - the environment is production,
  - no authorized, published real data exists,
  - the demo houses contain records the seed did not create (unless `--include-user-content` is passed).
- **Seed:** once real authorized data exists, `pnpm db:seed` no longer recreates the demo catalogue (`SEED_DEMO_CATALOG=true` overrides this).

## Results (measured 2026-11-30, dev database on Neon, images in R2)

**Discovery** (Bidspirit feed; every listed catalogue is ENDED):

| House | Completed auctions | Range | Lots | Images in the source |
|---|---|---|---|---|
| Tiferet | 74 | 2018-05-31 → 2026-11-18 | 13,530 | 43,507 |
| Genazym | 23 | 2018-03-21 → 2026-11-08 | 2,720 | 21,944 |
| Torah Auctions | 22 | 2022-12-15 → 2026-11-29 | 3,074 | 21,364 |

**Imported so far** (the two most recent sales per authorized house). Verified lot by lot against the source:

| House | Auctions | Lots | Sold / Unsold / Withdrawn / Unknown | Images attached / in source | Originals stored |
|---|---|---|---|---|---|
| Tiferet | sale-71 (2026-06-30), sale-72 (2026-11-18) | 210 / 210 | 113 / 97 / 0 / 0 | 1,029 / 1,031 | 2,754 MB (1,027 files) |
| Genazym | sale-22 (2026-02-15), sale-23 (2026-11-08) | 136 / 136 | 135 / 1 / 0 / 0 | 1,762 / 1,764 | 6,967 MB (1,762 files) |
| Torah Auctions | not imported (rights `UNVERIFIED`) | 0 | — | — | — |

- **Results:** every result and every opening and sold price matches the source exactly.
- **The 4 images not attached:**
  - 2 return HTTP 403 at the source itself: Genazym 77240 lot 34, Tiferet 76770 lot 3.
  - 2 are byte-for-byte duplicates of another image on the same lot, so they are shown once.
- **GIF images:** 7 were initially rejected because GIF was not an accepted format. They were imported with `retry-images` after GIF support was added.
- **Storage:** originals average 2.7 MB (Tiferet) and 4.0 MB (Genazym). The full archive of these two houses alone would be about 200 GB of originals in R2, before derivatives.
- **Demo data:** **not removed yet**. Four fictional seed houses (41 lots) still sit alongside the real data. Running `cleanup` needs the owner's approval for the environment.

## Known limitations

- The feed has no auction covers or house logos. They are added manually with `pnpm media:set`.
- No bid counts, no confirmation of whether the price includes the premium, and no withdrawn/cancelled distinction beyond `removedFromAuction`.
- Images the house hides after the sale are not in the feed.
- A URL de-duplicated by content hash keeps no row of its own. If its lot is synced again, the URL is downloaded again (harmless, and it is not stored twice).
- Jobs cut off without a clean stop (process killed) stay in `RUNNING` until they are marked manually. During the review, 3 such jobs were marked `INTERRUPTED`.
