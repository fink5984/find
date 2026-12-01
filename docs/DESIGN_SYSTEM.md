# FIND design system (Phase 04.7)

The "Modern Premium" direction of `design/find_v3_design_reference.html`, refined for a commercial
marketplace of high-value objects. The brand colours and the wordmark are unchanged; hierarchy now
comes from typography, spacing, alignment and hairlines rather than boxes, colour and weight.

## Files

| File | Holds |
|---|---|
| `packages/ui/src/styles/tokens.css` | The only source of colour, type scale, weights, spacing, radii, elevation, focus, motion |
| `packages/ui/src/styles/components.css` | Base, buttons, header, search, chips, **lot grid / lot card / price line / sale result** (one definition each), auction card/row, lot page and gallery, pagination, dialog, footer, **account menu** |
| `packages/ui/src/styles/catalog.css` | Favourite toggle, catalogue toolbar and phone filter sheet, sale header / status line / results summary / sale details, image viewer, notifications, account area, home sections, house directory and storefront |
| `packages/ui/src/styles/workspace.css` | Management workspace building blocks (side navigation, panels, forms, tables) |
| `packages/ui/src/styles/management.css` | Management shell (`.m-*`), header actions, checkbox lists, save state |
| `packages/ui/src/styles/live.css` | Live room, control room and broadcast screens |

Phase 04.7 removed the duplicated definitions of the lot card, lot grid, image frame, price and sale
result between `components.css` and `catalog.css`, and the account menu that was split across
`live.css`, `management.css` and `workspace.css`. New rules go into the file that owns the
component — never as an override layer in another file.

## Tokens (changes in 04.7)

- **Weights**: regular 400, medium 500, semibold/bold 600, heavy 650, black 700. Headings use 600;
  700 is kept for the few display figures. Nothing in the interface uses 750–800 any more.
- **Type scale**: 2xl 20, 3xl 22, 4xl 28, 5xl 32, display clamp(28–40). Lot titles 15/500.
- **Shape**: controls, chips and images 6px, panels 8px, dialogs 12px. Pills only for counters
  and small status marks. Buttons are rectangular with a 6px radius.
- **Colours added**: `--f-color-ink-2` (dense body text), `--f-color-faint`, `--f-color-surface-2`
  (image frames), `--f-color-sold` (restrained dark green), `--f-color-unsold` (neutral grey).
- **Header** 64px (one row on desktop), controls 40px.

## Rules

1. **Results are typography.** `SaleResult` shows a short status word (sold = dark green, every
   other outcome neutral), the final price in the ink colour and the price basis muted. No coloured
   boxes, no icons, no error styling for an unsold lot. Variants: `card`, `list`, `row`, `page`.
2. **Finished catalogues show results only.** Opening price and estimate of a finished lot appear
   on the lot page, under "sale details" (`LotHistory`), never on the cards.
3. **One lot number per card**, at the start of the kicker line (`lotLabel`).
4. **Images are never cropped or distorted.** Grids set `--f-lot-ratio` to the median ratio of
   their photographs (clamped 4:5–2:1) so rows align without large empty bands; the one-column
   phone layout uses each photograph's own ratio (`--f-img-ratio`). Cards request the 480px
   thumbnail through `srcset`; width/height attributes prevent layout shift.
5. **Money** is formatted by `formatMoney`: the currency symbol leads in every locale
   (`$3,200`, `₪1,500`, `€980`, `CHF 1,200`), ranges carry the symbol once (`$1,500–2,000`),
   amounts are exact decimals from minor units and render inside an LTR isolate.
6. **Status lines, not banners.** The sale status sits between hairlines; only a live sale gets
   emphasis. Empty sections are omitted or shown as one quiet line.
7. **Strong colour is reserved** for live, outbid, disconnection, win and actions that need
   immediate attention.
8. **Management favours density**: tables, one consistent place for primary actions per screen,
   secondary actions in the header action group.
