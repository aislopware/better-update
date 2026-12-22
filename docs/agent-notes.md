# Notes for agents

## Deployment values

A new key goes into `KEYS` in `packages/deploy-config/src/index.ts` and into `.env.deploy.example`. Code reads the values from `vars` (server), `lib/site-config` (web) and `SERVICE_DEFAULTS` (CLI). Worker config is `apps/{server,web}/cloudflare.config.ts`, read live: no config generator, `wrangler.jsonc` or `*.generated.ts`. In `.gitlab-ci.yml`, runner tags, images and registries are `BU_CI_*` variables. See [self-hosting.md](self-hosting.md).

## Tooling

- `bun`/`bunx` only. The Cloudflare CLI is `bunx cf`; `wrangler` only for `secret put --name <worker>`, `tail` and the e2e harness. Deploy per app with `bun run deploy` in `apps/server` or `apps/web`.
- `bun run lint` is lint and typecheck. `bun run test` is the unit tests; `test:integrations`, `test:e2e` and `test:all` cover the rest.
- Check the skill's plugin with `claude plugin validate .claude-plugin/marketplace.json --strict`.

## Server (`apps/server/src/`)

A functional core with an imperative shell, one directory per layer. `domain/`, `http/`, `lib/` and `protocol/` do no I/O; `Effect.promise`/`tryPromise` appear only in `repositories/` and `cloudflare/*Live`; `handlers/` never touch `env.DB/KV/R2` and never throw. No service-class layer.

## UI

- Import from `@better-update/ui/components/<name>`, never `@cloudflare/kumo` directly, and style with Kumo tokens only (plus `terminal*` and `brand*`).
- Hand-written compositions beside the generated pass-throughs must be negated back into `packages/ui/oxlint.config.ts`.
- React Compiler memoizes `apps/web`: no `useMemo`/`useCallback`/`memo` for render cost, and never suppress a `react/*` compiler rule, since that makes it skip the component. It does not compile a `use*` hook that calls no hook: give that one a `useMemo` with the reason, or inline it.

## Lint and tests

- Fix the cause before disabling a lint; a disable is inline with `-- <reason>`. Rule changes go only in `packages/oxlint-config/src/base.ts`.
- Tests use vitest globals, and `@effect/vitest` with `Effect.provideService` rather than `vi.mock`.
