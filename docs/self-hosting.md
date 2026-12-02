# Self-hosting

This repository is **deployment-neutral**: no account id, zone id, hostname,
database id or contact address for any particular instance is tracked in git.
Everything that ties a checkout to one Cloudflare account lives outside it.

```
process.env                   CI variables — highest precedence (BU_* keys only)
.env.deploy                   ignored — YOUR instance
(generic fallbacks in code)   resource NAMES only, never identity
```

A clone with nothing configured still installs, typechecks, tests and runs
`vite dev`: the resolver substitutes obvious placeholders (`localhost`,
all-zero ids). Deploying refuses them — `deploy`, `d1:migrate:remote` and the
CLI release builds resolve the config in strict mode (`BU_DEPLOY_STRICT=1`) and
fail on a placeholder.

Nothing is generated. `@better-update/deploy-config` resolves the values at the
moment each consumer needs them:

| Consumer         | Reads the values in                                           |
| ---------------- | ------------------------------------------------------------- |
| server Worker    | `apps/server/cloudflare.config.ts` (bindings, routes, `vars`) |
| web Worker + SPA | `apps/web/cloudflare.config.ts`, `apps/web/site-defines.ts`   |
| CLI binary       | `apps/cli/src/services/service-defaults.ts` (a Bun macro)     |

`cf`, the Cloudflare Vite plugin and the Workers vitest plugin all evaluate the
`cloudflare.config.ts` files directly, and the CLI macro bakes its defaults in
when `bun build` bundles it. To change the **shape** of a Worker config (add a
binding, a route, a cron), edit its `cloudflare.config.ts`. To change the
**values**, edit `.env.deploy`. The full key list, with which ones are required,
is `.env.deploy.example`.

## Deploying your own instance

### 1. Point the repo at your account

```sh
cp .env.deploy.example .env.deploy
```

Seven keys are required: `BU_CF_ACCOUNT_ID`, `BU_APP_HOST`, `BU_ASSET_CDN_HOST`,
`BU_EMAIL_SENDER` and the three resource ids that step 2 fills in. Everything
else has a generic fallback or is off when empty.

A **custom domain is required for the dashboard**: the server and web workers are
separate deployments that share one origin, split by route (`/api/*` → server,
everything else → web). Leave `BU_CF_ZONE_ID` empty and the config drops every
route and enables `workers.dev` — the two workers then land on different origins,
so the dashboard's same-origin API calls will not resolve. That mode is only
useful for an API-only instance driven by the CLI, with `BU_APP_HOST` set to the
server worker's `*.workers.dev` host.

### 2. Create the Cloudflare resources

```sh
bunx cf auth login           # or export CLOUDFLARE_API_TOKEN
bun run bootstrap            # add --dry-run to see the commands first
```

This creates the D1 database, both KV namespaces and the R2 buckets (including
the `-e2e` preview buckets the R2 test suite needs), then writes the resulting
ids back into `.env.deploy`. It is safe to re-run: existing resources are looked
up rather than recreated.

It also sets the CORS rule on the assets bucket that lets the browser PUT logos
and avatars to a presigned URL, allowing `BU_APP_HOST` and — when set —
`BU_VAULT_HOST`. That rule lives on the bucket rather than in `cloudflare.config.ts`,
so re-run `bun run bootstrap` after changing either hostname or after recreating
the bucket; otherwise logo uploads fail the preflight with a CORS error.

### 3. Set the secrets

Secrets never live in the deploy config. Set them on the server worker with
Wrangler, which prompts for each value so it never lands in shell history
(`--name` is your `BU_SERVER_WORKER_NAME`, `better-update-server` by default;
on a fresh account Wrangler offers to create the worker):

```sh
cd apps/server
bunx wrangler secret put BETTER_AUTH_SECRET --name better-update-server    # openssl rand -base64 32
bunx wrangler secret put INSTALL_TOKEN_SECRET --name better-update-server
bunx wrangler secret put R2_SECRET_ACCESS_KEY --name better-update-server  # pairs with BU_R2_ACCESS_KEY_ID
bunx wrangler secret put GITHUB_CLIENT_SECRET --name better-update-server  # only if BU_GITHUB_CLIENT_ID is set
bunx wrangler secret put GOOGLE_CLIENT_SECRET --name better-update-server  # only if BU_GOOGLE_CLIENT_ID is set
bunx wrangler secret put CLOUDFLARE_API_TOKEN --name better-update-server  # only to READ analytics — see below
bunx wrangler secret put APT_SIGNING_SECRET --name better-update-server    # only to serve APT repositories — see below
```

`cf deploy` keeps the secrets already set on a worker, so they survive every
later deploy.

`APT_SIGNING_SECRET` (`openssl rand -base64 32`) is what every project's APT
repository signing key is derived from: an Ed25519 OpenPGP key per project,
never stored, the same in every Worker. Machines that added a repository
trust that key, so **never change or lose this secret** — a new one means a
new key for every project and `apt update` failing until each machine
re-fetches `key.asc`. Leave it unset and `/feeds/<projectId>/linux/apt/`
answers 404; the other desktop feeds are unaffected.

`CLOUDFLARE_API_TOKEN` is the one secret nothing else needs. Writing telemetry
uses the `ANALYTICS` binding and works without it; **reading** it back goes
through the Analytics Engine SQL API, which is an account-level HTTP endpoint
and wants a token with **Account → Account Analytics → Read**. Leave it unset
and every chart on the project page reports "Analytics unavailable" — the rest
of the dashboard is unaffected, and the Worker logs
`Analytics Engine query failed` with the HTTP status behind it.

None of the deploy-config values are secrets in the cryptographic sense — an
account id, a zone id, a database uuid or an R2 access key **id** is useless
without a matching API token. They stay out of git because they describe _one
operator's_ infrastructure, not because leaking them grants access.

### 4. Migrate and deploy

```sh
cd apps/server && bun run d1:migrate:remote && bun run deploy
cd ../web && bun run deploy
```

Sign in with an address listed in `BU_SUPERADMIN_EMAILS` — that account is
auto-promoted to superadmin on first login and can approve everyone else.

By default any approved user may create organizations. Set
`BU_ORG_CREATION=superadmin` to reserve that to superadmins: everyone else then
joins an organization by invitation, and their sign-up lands on a page asking
them to get invited. The value is read by both Workers, so redeploy both after
changing it.

### 5. Point the CLI at your server

The CLI build bakes your `BU_APP_HOST` into its defaults, so a CLI built from
your fork already targets your instance. Users of a CLI built
elsewhere can override it per machine:

```sh
export BETTER_UPDATE_URL=https://updates.example.com
export BETTER_UPDATE_ASSET_CDN_URL=https://updates.example.com
```

## Notes

- **CI.** `.gitlab-ci.yml` is the whole pipeline (test → release → deploy →
  publish) and names no particular GitLab instance, registry or runner, so a
  fork runs it unmodified. A pipeline that deploys supplies the same keys as
  CI/CD variables; the environment wins over `.env.deploy`, and `turbo.json`
  hashes `BU_*` into every task so a changed value rebuilds. Test and lint jobs
  need none of them — they run on placeholders. Four `BU_CI_*` variables
  describe the runners, not the deployment (the resolver ignores them). `BU_CI_LINUX_TAG` / `BU_CI_MACOS_TAG` are
  **required** — their tracked values are placeholders, and a job whose tag
  matches no runner sits pending forever. `BU_CI_IMAGE` (Linux image) and
  `BU_CI_MACOS_IMAGE` (macOS VM) are optional. The Linux jobs bootstrap their own toolchain on a plain `node:26-trixie`;
  building `ci/Dockerfile` and pointing `BU_CI_IMAGE` at it turns every install
  step into a no-op. Only the two bsdiff jobs need a macOS runner — the rest of
  the pipeline is Linux.
- **Signed macOS CLI.** Set `BETTER_UPDATE_ROBOT` (masked + protected) to a
  robot whose project has your Developer ID Application certificate and an ASC
  API key bound, and `build-cli-apple` signs the binary with itself from the
  vault and notarizes it (`BU_CLI_SIGNING_CERTIFICATE_ID` /
  `BU_CLI_NOTARY_ASC_KEY_ID` pick the credentials). Without it the binary ships
  ad-hoc signed, and macOS asks again for Keychain access after every update.
- **Zone rules for device traffic.** Three zone rules that live in the
  dashboard, not the repo. Set them on your app host (`BU_APP_HOST`) and asset
  host (`BU_ASSET_CDN_HOST`):
  - **Compression Rule** for `starts_with(http.request.uri.path, "/manifest/")`
    on the app host, with `http.response.content_type.media_type eq
    "application/octet-stream"`, algorithms `zstd`, `brotli`, `gzip`. Without
    it, launch bundles go out uncompressed: Cloudflare does not compress
    `application/octet-stream` by default. Never force an encoding: iOS
    advertises and decodes only `gzip`/`deflate`/`br`, and a body it cannot
    decode fails the asset hash check (see
    `docs/specs/server/19-bundle-diffing.md`).
  - **Cache Rule** for `starts_with(http.request.uri.path, "/assets/")` on the
    asset host: eligible for cache, edge TTL one year for 2xx, no caching for
    errors. Asset keys carry no file extension, so the default cache never
    stores them. They are content-addressed, so a year is safe.
  - **WAF skip** of the managed rulesets for `GET`/`HEAD` on
    `/manifest/*` of the app host. After a crash, `expo-updates` sends the
    error text in `expo-fatal-error` on its next manifest request, and the
    managed rules block text that looks like XSS or SQL. That request is the
    one that delivers the fix or the rollback. Rate limiting and DDoS rules
    stay on.
- **Legal pages.** `/terms` and `/privacy` are the upstream operator's documents
  (governed by Vietnamese law, naming the upstream operator). If you run a public
  instance, rewrite `apps/web/src/routes/{terms,privacy}.tsx` for your own entity
  and jurisdiction — only the contact address is configuration (`BU_LEGAL_EMAIL`).
- **Email.** Invitation email goes out through Cloudflare Email Routing from
  `BU_EMAIL_SENDER`; that address must be verified on your zone or sending fails.
- **Vault origin.** `BU_VAULT_HOST` is an isolated origin for the env-vault
  unlock UI (its own CSP, its own storage). Leave it empty to disable it — vault
  mutations then stay CLI-only, and the flow is still exercisable on `*.localhost`
  in local development.
- **Asset CDN.** `BU_ASSET_CDN_HOST` is the public origin of the assets R2
  bucket — attach a custom domain to it on your zone. It cannot fall back to
  `BU_APP_HOST`: the Worker has no `/assets/*` route, so that host serves the
  dashboard SPA and every OTA asset would 404.
- **Build output.** `vite build` writes the deployable Worker to
  `.cloudflare/output/` and its binding types to `.cloudflare/types/` (both
  git-ignored). `bun run deploy` always runs `vite build` before
  `cf deploy --prebuilt`, so a changed id can never ship from a stale build.
- **D1 read replication.** Safe to turn on (D1 > database > Settings, or
  `PUT /accounts/{account_id}/d1/database/{database_id}` with
  `{"read_replication":{"mode":"auto"}}`). Every request except the manifest
  route starts its D1 session on the primary, so the CLI's multi-request
  flows and the publish coordinator see every committed write. The manifest
  route (`/manifest/*`, polled by every device) reads the nearest replica
  first, so devices far from the primary's region skip that round trip. It
  trusts the replica only while the replica clock is recent: a cron stamps
  `replica_heartbeat` on the primary every minute, and a replica whose copy of
  that stamp is older than 150 s (`MAX_REPLICA_LAG_MS`), or that does not know
  the channel, is skipped for a primary read. A rollback, delete or publish
  therefore reaches devices within that bound (usually within seconds), not on
  the very next poll. With replication off the replica session simply runs on
  the primary. The every-minute cron is part of the Worker config; if it
  stops, the stamp goes stale and the route falls back to the primary on
  every request (slower, never wrong).
