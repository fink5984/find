# ADR 0003 — ES modules for all Node packages

- Status: Accepted (package 01)
- Date: 2026-11-30

## Context

NestJS 12 is published as ESM only (`"type": "module"`). Mixing CommonJS application code with ESM-only framework packages relies on `require(esm)` interop and complicates tooling.

## Decision

- **ESM everywhere:** `apps/api`, `packages/contracts`, `packages/config` and `packages/db` are `"type": "module"`.
- **TypeScript:** they compile with `module`/`moduleResolution: nodenext`, and relative imports use `.js` suffixes.
- **Prisma:** generates its client with `moduleFormat = "esm"` and `importFileExtension = "js"` into `packages/db/src/generated` (git-ignored, regenerated on build).
- **`packages/ui`:** ships TypeScript source and is compiled by Next.js (`transpilePackages`).
- **Tests:** Vitest uses `unplugin-swc` for the API so decorator metadata (`emitDecoratorMetadata`) works, which Nest DI requires.
- **Lint exception:** NestJS files disable `consistent-type-imports`, because DI needs runtime class references in constructors.

## Consequences

- Tools that load TypeScript config through CommonJS, like Playwright's config loader, must not use `import.meta` in their config files.
- `packages/db` must be built (`prisma generate && tsc`) before the API runs. `pnpm build:packages` and `pnpm dev` handle that.
