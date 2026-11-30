# ADR 0007 — Web: i18n routing, design system and rendering

- Status: Accepted (package 01)
- Date: 2026-11-30

## Decision

**Locales and direction**
- Path-prefixed locales `/he` (default, RTL) and `/en` (LTR). `/` redirects to `/he`. `<html lang dir>` is set per locale in the `[locale]` root layout.
- Dictionaries live in `src/i18n/dictionaries`; English is typed against the Hebrew shape, and a unit test checks key parity.
- The language switch keeps the current path and query.
- All layout uses CSS logical properties. Directional icons flip in LTR.

**Design system (`@find/ui`)**
- One token file of CSS variables (`tokens.css`) plus one component stylesheet (`components.css`, `f-` class prefix), derived from the reference's final "Modern Premium" block.
- No CSS-in-JS and no third-party UI kit, so nothing default-styled leaks in. Native `<dialog>` provides an accessible modal: focus trap, Escape, inert background.
- Components are presentational and server-compatible. They receive all copy through props and render links through an injectable `linkAs` (Next.js `Link`), which keeps the package framework-agnostic.

**Fonts**
- Noto Sans Hebrew is self-hosted from `@fontsource-variable` (no Google Fonts requests). Heebo and Arial are fallbacks.

**Rendering**
- Catalogue pages are dynamic (`force-dynamic`) and fetch with `cache: "no-store"`. Data is live (status now, bids later), and the build doesn't depend on a running API. A caching/ISR strategy is planned for the growth package.
- `loading.tsx` skeletons exist **only on list routes** (home, lots, auctions). On detail routes a streaming boundary would commit HTTP 200 before `notFound()`, and missing or draft resources must return a real **404**. This is verified by e2e.
- A Next.js 16 `proxy.ts` returns 400 for paths with malformed percent-encoding instead of a framework 500.

**URL state and API access**
- Filters, sort and pagination live in query params, parsed defensively so invalid values fall back to defaults. The lots page defaults to upcoming and open auctions, which is what a visitor can act on; past and all are one chip away.
- Same-origin proxy: `next.config.ts` rewrites `/api/v1/*` and `/api/docs*` to the API, so future session cookies stay first-party. Server components call the API through `API_INTERNAL_URL`, which is never exposed to the browser.

**Bidding**
- The bid button is rendered **disabled**, with a lock icon and an explanation, in package 01.
