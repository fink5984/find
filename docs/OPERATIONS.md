# Operations: logging, errors, configuration, rate limiting

## Configuration

- All settings come from environment variables. See [`.env.example`](../.env.example).
- The API validates them at boot (`apps/api/src/config/app-config.ts`) and exits with a `config_invalid` log line that lists the problems **without echoing values**.

| Variable | Used by | Notes |
|---|---|---|
| `DATABASE_URL` | api, db scripts | secret, never logged |
| `DIRECT_DATABASE_URL` | prisma CLI (migrations) | optional non-pooled URL (Neon); used only when it addresses the same DB as `DATABASE_URL`; secret |
| `TEST_DATABASE_URL` | integration/e2e | name must contain `test` |
| `STORAGE_DRIVER` + `S3_*` | api | `s3` = S3-compatible storage (Cloudflare R2); keys are secrets |
| `API_PORT` | api | default 4000 |
| `WEB_ORIGIN` | api | CORS allow-list (comma-separated) |
| `MEDIA_BASE_URL` | api | `/media` or an `https://` CDN base |
| `LOG_LEVEL` | api | `debug`, `info`, `warn` or `error` |
| `API_DOCS_ENABLED` | api | defaults to `false` in production |
| `API_INTERNAL_URL` | web (server only) | never sent to the browser |

## Database and object storage (development setup)

- **Database:** development runs on Neon. `DATABASE_URL` points at the pooled host and `DIRECT_DATABASE_URL` at the direct host. Run `pnpm db:migrate` (`prisma migrate deploy`) to apply migrations; it never resets. Tests keep using the local disposable `TEST_DATABASE_URL`.
- **Images:** stored in Cloudflare R2 (`STORAGE_DRIVER=s3`, `S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com`, `S3_REGION=auto`).
  - The bucket stays private.
  - Uploads go straight from the browser to R2 via presigned PUT.
  - Originals stay under `originals/`.
  - Validated derivatives and seed images go under `u/`.
  - The API streams only `u/*` at `/media/u/*`, with a sandbox CSP and immutable caching. A CDN or custom domain can take over this route later through `MEDIA_BASE_URL`.
- **`pnpm media:sync`:** idempotent.
  - Uploads the seed placeholder images to `u/seed/` in the configured storage.
  - With S3/R2, also sets the bucket CORS for `WEB_ORIGIN` / `PUBLIC_WEB_URL`.
  - Run it once per new bucket, and again after adding a web origin.
- **Integration and e2e tests:** always use local storage (`.local/test-storage`, `.local/e2e-storage`), never R2.

## Structured logs

- **API:** JSON lines through `JsonLogger`, including Nest framework logs. Each request emits one `http_request` line with:
  - `requestId`, which honours a well-formed incoming `X-Request-Id` and is echoed in the response header and in error bodies;
  - `method`;
  - `path`, without the query string;
  - `status`;
  - `durationMs`.
- **Never logged:** query strings, headers, bodies or connection strings. Keys that look like secrets are redacted.
- **Unhandled errors:** `unhandled_exception`, with the stack server-side only. The client gets a generic `INTERNAL_ERROR` plus `requestId`.
- **Web:** a JSON line `api_unreachable` (API path, low-level cause code, attempt). Idempotent GETs are retried once on connection-level errors. The error boundary shows a generic message and logs only the digest.

## Error envelope

```json
{ "error": { "code": "VALIDATION_FAILED", "message": "Request validation failed",
             "details": [{ "field": "pageSize", "issue": "pageSize must not be greater than 60" }],
             "requestId": "…" } }
```

## Security headers

- **API:** `helmet` defaults minus CSP. CSP isn't meaningful for JSON and would block Swagger UI.
- **Web:** `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options: DENY` and `Permissions-Policy`. A nonce-based CSP is planned with auth (package 02).

## Rate-limit plan for production (not enabled in package 01)

Package 01 is a read-only public catalogue with no rate limiting enforced in code. Plan before any public deployment:

1. **Edge layer** (CDN/WAF, e.g. Cloudflare in front of web and API): coarse per-IP limits, bot management, and caching of public GETs.
2. **Application layer** (API): `@nestjs/throttler` with a Redis store shared across instances. Per the architecture baseline, Redis is optional and never authoritative. Initial budgets:
   - public catalogue reads: 120 requests/min per IP, burst 40;
   - search (`GET /lots` with `q`): 30 requests/min per IP;
   - health endpoints: excluded; internal network only for `/ready`.
3. **Response:** HTTP 429 with the `RATE_LIMITED` error code and a `Retry-After` header. The code already exists in the contract and the exception filter.
4. **Server-to-server traffic:** the web server's calls to the API are exempted by network policy or a signed internal header, never by trusting `X-Forwarded-For` from the public internet.
5. **Later packages:** stricter per-account limits on authentication, bidding and other mutations (packages 02–03). Bidding limits must never drop a valid bid silently; they reject with an explicit error before the command reaches the bidding service.

## Known upstream warnings

- `pg` prints a `DeprecationWarning` ("client.query() when the client is already executing a query") from inside `@prisma/adapter-pg` during batched transactions. It's harmless today; track it on the next Prisma upgrade.
- pnpm prints Node engine warnings on Node 22.12 (ADR 0002) and peer warnings for eslint-config-next plugins on ESLint 10 (ADR 0001).
