# ADR 0008 — Local databases and test-database safety

- Status: Accepted (package 01)
- Date: 2026-11-30

## Context

Development must work on Windows without Docker. The development machine already had a password-protected PostgreSQL 17 service whose credentials were not available, and an unrelated Scoop PostgreSQL 18 cluster. Neither should be modified.

## Decision

- **Project-local cluster:** a dedicated PostgreSQL cluster under `.local/pgdata` (git-ignored), on port **5433**, created with PostgreSQL 17 binaries.
  - It uses `scram-sha-256` auth with a randomly generated password stored only in `.env`.
  - It listens on localhost only.
  - `scripts/local-db.ps1` reproduces this setup (`init`/`start`/`stop`/`status`).
- **Two databases:** `find_dev` for development and `find_test` for integration and e2e tests.
- **Safety rules** in the integration global setup and the e2e `prepare-db` script:
  - use `TEST_DATABASE_URL` only;
  - refuse database names without `test`;
  - refuse when it equals `DATABASE_URL`;
  - apply migrations with `prisma migrate deploy` only (never reset or drop), then run the idempotent seed.
- **E2E isolation:** the e2e stack runs on separate ports (API :4100, web :3100), so it never interferes with dev servers on :4000/:3000.
- **Optional alternatives:** Docker Compose on port 5434 is available for developers who prefer it. A managed test database (for example Neon) works through `TEST_DATABASE_URL`.

## Consequences

- After a reboot the local cluster must be started with `scripts/local-db.ps1 start`, or `pg_ctl` directly.
- Tests share one seeded test database and run their files sequentially (`fileParallelism: false`) to avoid cross-test interference.
