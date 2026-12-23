# Notes for agents

## Deployment values

A new key goes into `KEYS` in `packages/deploy-config/src/index.ts` and into `.env.deploy.example`. Code reads the values from `vars` (server), `lib/site-config` (web) and `SERVICE_DEFAULTS` (CLI). Worker config is `apps/{server,web}/cloudflare.config.ts`, read live: no config generator, `wrangler.jsonc` or `*.generated.ts`. In `.gitlab-ci.yml`, runner tags, images and registries are `BU_CI_*` variables. See [self-hosting.md](self-hosting.md).

## Tooling

- `bun`/`bunx` only. The Cloudflare CLI is `bunx cf`; `wrangler` only for `secret put --name <worker>`, `tail` and the e2e harness. Deploy per app with `bun run deploy` in `apps/server` or `apps/web`.
- `bun run lint` is lint and typecheck. `bun run test` is the unit tests; `test:integrations`, `test:e2e` and `test:all` cover the rest.
- Check the skill's plugin with `claude plugin validate .claude-plugin/marketplace.json --strict`.
- `.agents/skills` is vendored: never edit it, update it with `DISABLE_TELEMETRY=1 bunx skills update -p -y` and read the diff. Where a skill disagrees with this file (a global `cf` install, `wrangler.jsonc`), this file wins.
- Before using Effect, TanStack or Turborepo APIs, read the docs shipped with the installed version: `apps/server/node_modules/effect/AGENTS.md`, `apps/web/node_modules/@tanstack/{react-start,react-router,react-table}/skills`, `node_modules/turbo/docs`.

## Server (`apps/server/src/`)

A functional core with an imperative shell, one directory per layer. `domain/`, `http/`, `lib/` and `protocol/` do no I/O; `Effect.promise`/`tryPromise` appear only in `repositories/` and `cloudflare/*Live`; `handlers/` never touch `env.DB/KV/R2` and never throw. No service-class layer.

## UI

- Import from `@better-update/ui/components/<name>`, never `@cloudflare/kumo` directly, and style with Kumo tokens only (plus `terminal*` and `brand*`).
- Hand-written compositions beside the generated pass-throughs must be negated back into `packages/ui/oxlint.config.ts`.
- React Compiler memoizes `apps/web`: no `useMemo`/`useCallback`/`memo` for render cost, and never suppress a `react/*` compiler rule: each one reports a component the compiler skips. It does not compile a `use*` hook that calls no hook: give that one a `useMemo` with the reason, or inline it.
- Open a dialog from a row menu with `useRowDialog()`, never by rendering it in the row: a refetch that moves the row off the page takes the dialog and its draft with it.
- A create or edit dialog closes through `useFormDialog()`, so the late answer to a dismissed form does not close the one opened after it.
- Kumo's `Popover.Content` drops `aria-label`: name a popover with a `Popover.Title`, `sr-only` when it should not show.
- React Compiler caches what a component reads from a TanStack Table row or header, because those objects keep their identity: read it where the table is, and pass it down as a prop.

## Lint and tests

- Fix the cause before disabling a lint; a disable is inline with `-- <reason>`. Rule changes go only in `packages/oxlint-config/src/base.ts`.
- Tests use vitest globals, and `@effect/vitest` with `Effect.provideService` rather than `vi.mock`.
