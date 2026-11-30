# ADR 0012 — All database sessions run in UTC

- Status: Accepted (package 03)
- Date: 2026-11-30

## Context

The package-03 benchmark reported an outbox dispatch lag of exactly two hours. Investigation showed how the Prisma pg driver adapter handles time:
- it sends JavaScript `Date` parameters as UTC wall-clock time **without an offset**;
- it ignores the offset of `timestamptz` values it reads.

With a server `TimeZone` other than UTC (the local test cluster runs `Asia/Jerusalem`), two things follow:
- values written through Prisma are stored shifted by the zone offset;
- SQL `now()` / `CURRENT_TIMESTAMP` values read through Prisma are shifted the other way.

Each path is self-consistent, but mixing them is wrong by the offset. For the engine that would distort pre-bid cutoffs (database clock compared with stored instants), lease expiry and audit timestamps. Neon development databases run in UTC, so the bug was latent there.

## Decision

`createPrismaClient` (in `@find/db`) connects with `options: "-c TimeZone=UTC"`, and so does the realtime LISTEN client. Every FIND database session therefore runs in UTC, regardless of the server default.

## Consequences

- Prisma-written instants and database clock values now agree exactly (verified with a probe and covered by the benchmark lag measurement).
- Rows written before this change into a database whose server time zone is not UTC are shifted by that offset. This affects only local disposable databases; Neon/UTC databases are unaffected. No migration is needed.
