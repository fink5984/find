# ADR 0006 — Public API conventions

- Status: Accepted (package 01)
- Date: 2026-11-30

## Decision

- **Versioned prefix:** `/api/v1`. OpenAPI is generated from the code. Swagger UI is at `/api/docs` and JSON at `/api/docs/openapi.json`; both are disabled by default in production. A static export lives in `docs/api/openapi.json`.
- **Visibility:** one module ([`visibility.ts`](../../apps/api/src/modules/catalog/visibility.ts)) defines what is public. As defence in depth, the mapper refuses to serialise a non-public auction status.
- **Query validation:**
  - Global `ValidationPipe` with `whitelist` and `forbidNonWhitelisted`: **unknown query parameters are a 400**, so typos surface.
  - Pagination is bounded: `page` 1–500 and `pageSize` 1–60, with defaults of 1 and 24.
  - Sort keys come from whitelists in `@find/contracts`.
  - Free text: at most 100 characters, trimmed, with LIKE wildcards escaped (verified necessary: Prisma's `contains` doesn't escape `%`/`_`).
- **Path parameters:** malformed slugs or lot numbers produce **404**, identical to unknown ones, without a database query. Lot numbers are normalised to upper case.
- **Mismatches are 404s:** house, auction and lot must match exactly. A lot reached through another house's or auction's URL returns 404.
- **Errors:** always `{ "error": { "code", "message", "details"?, "requestId"? } }`, with stable codes (`VALIDATION_FAILED`, `NOT_FOUND`, `RATE_LIMITED`, `SERVICE_UNAVAILABLE`, `INTERNAL_ERROR`). Framework messages are replaced with safe text, and 5xx details are only logged server-side.
- **Pagination is deterministic:** every ordering ends with a unique tie-breaker. Pages beyond the end return an empty `items` list (200).
- **Health:** `/api/v1/health` (liveness, no DB) and `/api/v1/health/ready` (DB `SELECT 1`, 503 when down).

## Consequences

- Clients must not send extra parameters such as cache-busters to the API. The web app calls it only through `apps/web/src/lib/api.ts`.
