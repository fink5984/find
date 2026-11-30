# ADR 0001 — Monorepo layout and technology stack

- Status: Accepted (package 01)
- Date: 2026-11-30

## Context

FIND needs a public marketplace, an operational portal for auction houses later, a REST API with OpenAPI, and PostgreSQL as the source of truth. The architecture baseline asks for:
- A modular monolith.
- pnpm workspaces with locked versions and strict TypeScript.
- No mandatory Docker.

## Decision

| Concern | Choice | Version (exact, locked) |
|---|---|---|
| Package manager | pnpm workspaces | 10.27.0 (`packageManager` field) |
| Language | TypeScript, `strict` | 6.0.3 |
| Web | Next.js App Router + React | 16.4.6 / 19.3.1 |
| API | NestJS on Express 5 + `@nestjs/swagger` | 12.6.3 / 12.1.3 |
| DB access | Prisma ORM with the `@prisma/adapter-pg` driver adapter | 7.10.1 |
| Database | PostgreSQL | 15+ (verified on 17) |
| Validation | class-validator / class-transformer (API DTOs) | 0.15.1 / 0.5.1 |
| Unit/integration tests | Vitest (+ `unplugin-swc` for Nest decorator metadata), supertest | 5.1.2 |
| E2E | Playwright (Chromium) | 1.65.1 |
| Lint | ESLint flat config, typescript-eslint, eslint-config-next (incl. jsx-a11y) | 10.16.0 / 8.74.0 / 16.4.6 |

The workspaces are:
- **apps:** `apps/api` and `apps/web`.
- **packages:** `packages/contracts`, `packages/db`, `packages/ui` and `packages/config`.

No `apps/worker` exists yet: there is no background work in package 01, and the baseline forbids empty services.

### Why these versions instead of the npm `latest` tag

- **Prisma: 7.10.1, the newest stable release.** npm's `latest` tag for `prisma` points to an `8.0.0-rc` release candidate.
- **TypeScript: 6.0.3.** TypeScript 7.0, the native port, is `latest`, but typescript-eslint 8.74 supports only `<6.1`, and parts of the toolchain rely on the TS 6 JS API.
- **ESLint: 10.** ESLint 9 is now marked deprecated on npm. ESLint 10 declares Node `^22.13`; see ADR 0002.

## Consequences

- Upgrading Prisma to 8 or TypeScript to 7 is a deliberate future step. Each needs a new ADR plus green lint, typecheck and tests.
- `eslint-config-next` 16.4.6's bundled plugins still declare an ESLint `^9` peer range. They were verified to run correctly on ESLint 10: a probe file triggered the Next, a11y and TS rules. The install shows peer warnings.
