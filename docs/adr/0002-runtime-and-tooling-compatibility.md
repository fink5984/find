# ADR 0002 — Node.js runtime policy and engine checks

- Status: Accepted (package 01)
- Date: 2026-11-30

## Context

The development machine runs **Node 22.12.0**. Several current dev tools declare `engines.node: ^20.19 || ^22.13 || >=24`. Examples: ESLint 10, `eslint-visitor-keys` 5 (via typescript-eslint), and Vitest 5 (`^22.12`). With `engine-strict=true`, pnpm refuses to install.

## Decision

- **Supported runtime:** Node `>=22.12` (root `engines`). **Recommended:** Node 24 LTS or `>=22.13`. `.nvmrc` says `24`, and CI runs Node 24.
- **`.npmrc`:** `engine-strict=false`, so engine mismatches become install warnings, not failures.
- **Verification on Node 22.12.0:** lint, typecheck, all unit, integration and e2e tests, and the production builds and runtime of both apps ran successfully.

## Consequences

- Developers on 22.12 see engine warnings during `pnpm install`. Upgrading Node removes them.
- If a tool ever genuinely breaks on 22.12, the remedy is upgrading Node, not pinning older tools.
