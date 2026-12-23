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
up rather than recreated. When a resource, an id or the CORS rule below could not be
set up, it prints the error of `cf` and exits 1: fix the cause and run it again. A KV
namespace is found by its exact title, `<BU_SERVER_WORKER_NAME>-SESSION_KV` and
`<BU_SERVER_WORKER_NAME>-BUILD_RESERVATIONS`; if yours has another title, set its id in
`.env.deploy` by hand.

An id that is already set is checked and kept, never replaced. If the check fails, the id
stays and the command exits 1. To have a resource created or looked up again, clear its id
first: after you deleted the resource, or in an `.env.deploy` copied for a second instance.
An empty `BU_*` environment variable hides the value in the file, from a deploy too. When
one hides an id, the command keeps the id, says so and exits 1: unset the variable.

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
auto-promoted to superadmin on first login and can approve everyone else. The
address must be **verified at GitHub or Google**: signing up, or linking a new
provider, is refused for an address the provider does not report as verified.

A change to `BU_GITHUB_CLIENT_ID` or `BU_GOOGLE_CLIENT_ID` needs a redeploy of both
Workers. The login page hides a provider without a client id, unless both ids are empty.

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

## Upgrading

Upgrade the **server before the CLI**, and deploy the server and the web console together, in working
hours. The new CLI refuses `update promote` with `--private-key-path` and `update republish
--rollout-percentage` against an older server.

1. Run the checks below and keep their output.
2. Note the time, so that [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)
   can restore the database to it (`bunx cf d1 time-travel restore <database-id> --timestamp <ISO time>`).
   If you ever restore, switch off the server Worker's cron triggers until you are sure: the daily cleanup
   trusts the database it sees and deletes assets that only later updates used.
3. Migrate and deploy both apps, as in [step 4](#4-migrate-and-deploy). In GitLab CI, the `release` job does
   this: its tags start the migration and both deploys at once, so finish the checks before you run it. The
   CLI's `publish-cli` job waits for a click. Give it once both deploys have passed.
4. Do the work under [After the upgrade](#after-the-upgrade).

Run each SQL statement below in the D1 console of the dashboard, or save it in a file and run:

```sh
bunx cf d1 query <database-id> --sql "$(cat query.sql)"
```

Do not paste a statement between single quotes on the command line: most contain single quotes themselves,
and the shell would remove them.

### Checks before you upgrade to migrations 0112 and 0113

These changes take effect with the **server**, installed CLIs included.

**Administrators.** Members and invitations could be created through raw sign-in library routes that are
now closed. Rows made that way stay valid, so confirm that you know every one:

```sql
SELECT organization_id, user_id, role FROM member WHERE role <> 'member';
SELECT organization_id, email, role, status FROM invitation WHERE status = 'pending';
```

Only an owner or a superadmin can remove an admin now, so make sure `BU_SUPERADMIN_EMAILS` names someone
you can reach. A script that called the raw `/api/auth/organization/*` routes to invite, remove or update
members must move to `/api/invitations`, `/api/members` and `/api/organization`.

**Unverified accounts.** New sign-ups need an email address the provider has verified. Existing accounts are
not checked again, so look at the ones with access:

```sql
SELECT id, email, role, approved FROM "user"
WHERE email_verified = 0 AND (approved = 1 OR role = 'admin');
```

**Organizations without members.** Deleting an organization that still had projects used to remove its
members and then fail. This lists what is left of them:

```sql
SELECT id, name, slug FROM organization
WHERE id NOT IN (SELECT organization_id FROM member);
```

Give each one an owner, with the address of an account that has signed in before. It must report one changed
row; none means that no account has that address:

```sql
INSERT INTO member (id, organization_id, user_id, role, created_at)
SELECT lower(hex(randomblob(16))), '<organization_id>', id, 'owner',
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM "user" WHERE email = '<email>';
```

If the organization is not wanted, that owner deletes it in the console **after** the upgrade (see
[Notes](#notes)).

**CLI logins.** Everyone who uses the CLI by hand must run `better-update login` once after the deploy.
Robot tokens (`BETTER_UPDATE_ROBOT`) are not affected. Check that no CI job uses a person's `auth.json` or a
pasted browser token: those stop working and must move to a robot. Tell your team before you deploy.

**CLI versions.** The server needs CLI 0.83.0 or newer. Check that no CI job pins 0.82.1 or older.

**Renamed environments.** Renaming an environment made its variables unreadable, because the name is sealed
inside each value. A rename is now refused while variables use the environment. This follows every rename back
from each variable to the name its value was sealed under, and lists the variables that are now somewhere else:

```sql
WITH RECURSIVE
renames AS MATERIALIZED (
  SELECT organization_id, created_at, json_extract(metadata, '$.from') AS old_name,
         json_extract(metadata, '$.to') AS new_name
  FROM audit_logs WHERE action = 'environment.rename'
),
steps AS (
  SELECT v.id, v.organization_id, v.environment, r.created_at AS sealed_at,
         v.environment AS name, '9999' AS renamed_at
  FROM env_vars v JOIN env_var_revisions r ON r.id = v.current_revision_id
  UNION ALL
  SELECT s.id, s.organization_id, s.environment, s.sealed_at, a.old_name, a.created_at
  FROM steps s JOIN renames a ON a.organization_id = s.organization_id
    AND a.new_name = s.name
    AND a.created_at = (
      SELECT max(x.created_at) FROM renames x
      WHERE x.organization_id = s.organization_id AND x.new_name = s.name
        AND x.created_at > s.sealed_at AND x.created_at < s.renamed_at)
),
sealed AS (
  SELECT id, organization_id, environment, name AS sealed_name, min(renamed_at)
  FROM steps GROUP BY id
)
SELECT organization_id, environment, sealed_name, count(*) AS unreadable,
       group_concat(quote(id), ', ') AS variable_ids
FROM sealed WHERE sealed_name <> environment
GROUP BY organization_id, environment, sealed_name;
```

Repair works before and after the upgrade. Back up the database, run the check once and save its output.
For each row, create the environment `sealed_name` in the console if it is not there (do not rename another
one to it), then run this with the values of the row:

```sql
UPDATE env_vars SET environment = '<sealed_name>' WHERE id IN (<variable_ids>);
```

- Run the repair right after the check: a value that somebody sets in between is readable where it is, and
  would be moved away.
- Repair from the saved output only, never from a second check. When two environments had the same name one
  after the other, a second check can list a variable that is already back, and moving it again makes it
  unreadable.
- A `UNIQUE constraint failed` error changes nothing: `sealed_name` still has a variable with one of these
  keys. Run the other rows first, then this one again. If two rows block each other, move one to an unused
  name in between. If a readable variable is in the way, delete the one you do not need.
- Then try `better-update env pull` on every environment in the output, and protect a recreated environment
  again if it was protected.
- Only the current value of a variable is checked. If you later restore a revision from the other side of a
  rename, set that value again.

**Assets that do not match their hash.** Before this release a client could store other content under a file
that another organization publishes. The check changes nothing:

```sh
bunx cf d1 query <database-id> \
  --sql 'SELECT hash, content_type, content_checksum FROM assets' > assets.json
bun run check:asset-hashes < assets.json
```

`valid` and `old form` are harmless. Treat every row in `bad` as a possible attack: find the updates that
use it (`SELECT update_id FROM update_assets WHERE asset_hash = '<hash>'`) and look at them before the next
publish of that file repairs the row. A custom upload script must now send `contentChecksum` and derive
`hash` from it.

**Signed updates.** The id in a signed manifest is now the update's id, so a signed update can no longer be
promoted unchanged, for example from staging to production. Use `better-update update promote <id> --channel
<name> --private-key-path <pem>`, or point the channel at the branch. If the key is offline, tell the person
who holds it that every promotion needs a new signature. Updates published from pre-signed files could never
be downloaded: publish again the ones that should be live.

**Reading a project needs a role.** Listing branches, channels, updates and a channel's compatible builds now
takes at least Reporter on the project. A robot belongs to one project, so a status bot that reads several
needs one reporter robot in each. For a person, grant Reporter on the project, or "All projects: Reporter" on
the Members page.

**Protected channels protect their branches.** Developers and developer robots can no longer publish to,
republish to, roll out on or rename a branch that a protected channel serves. `production` is protected by
default. This lists the branches that become protected, with the robots whose next publish would fail:

```sql
SELECT p.organization_id, p.slug AS project, c.name AS protected_channel, b.name AS branch,
  (SELECT group_concat(r.name || ' ' || r.id, ', ') FROM robot_account r
   WHERE r.project_id = p.id AND r.project_role = 'developer' AND r.revoked_at IS NULL
  ) AS developer_robots
FROM channels c
JOIN projects p ON p.id = c.project_id
JOIN protected_environment e
  ON e.organization_id = p.organization_id AND e.environment = c.name
JOIN branches b ON b.project_id = c.project_id
  AND (b.id = c.branch_id OR EXISTS (
    SELECT 1 FROM json_each(c.branch_mapping_json, '$.data') m
    WHERE json_extract(m.value, '$.branchId') = b.id))
WHERE NOT EXISTS (
  SELECT 1 FROM protected_environment e2
  WHERE e2.organization_id = p.organization_id AND e2.environment = b.name);
```

Preferably let CI publish to a branch that no protected channel serves, and have a maintainer promote the
update. Or raise the robot, which keeps its secret: `better-update credentials robot update <id> --role
maintainer`. A maintainer robot can also create and revoke robots, so guard that token more closely.

The same robots can no longer upload source maps for updates on those branches, and creating a branch named
after a protected environment takes a maintainer too.

**Credentials shared with all projects.** Only an org admin or owner can now delete a credential bound to all
projects, protected or not. Any member can create a project and is a maintainer there, which was enough
before. Someone else who runs `better-update credentials revoke` on one passes `--keep-local` and asks an
admin to delete the stored copy. Without it, the CLI of this release stops before anything is revoked; an older one
revokes the credential at Apple first and then fails with 403.

Downloading has not changed: a member who creates a project can still download these credentials, also
protected ones, and decrypt them with vault access. This lists what is shared. Bind what must stay restricted
to named projects instead (`better-update credentials bindings add … --project <id>`, then `bindings remove …
--all-projects`):

```sql
SELECT organization_id, resource_type, resource_id FROM org_credential_binding;
```

**Duplicate memberships.** Migration 0113 keeps one row per person and organization and cannot be undone. The
owner row stays, otherwise the row in force today, so nobody's access changes. **Save this output**; the first
row of each pair is the one that stays:

```sql
SELECT m.organization_id, u.email, m.id, m.role, m.created_at,
  (SELECT group_concat(pm.project_id || '=' || pm.role, ', ') FROM project_member pm
   WHERE pm.organization_id = m.organization_id
     AND pm.principal_type = 'member' AND pm.principal_id = m.id) AS project_roles,
  (SELECT om.role FROM org_project_member om
   WHERE om.organization_id = m.organization_id
     AND om.principal_type = 'member' AND om.principal_id = m.id) AS all_projects_role
FROM member m
JOIN "user" u ON u.id = m.user_id
WHERE EXISTS (
  SELECT 1 FROM member d
  WHERE d.organization_id = m.organization_id AND d.user_id = m.user_id AND d.id <> m.id)
ORDER BY m.organization_id, m.user_id, m.role <> 'owner', m.rowid;
```

**Vault access of deleted robots.** Migration 0112 removes it. This names the leftover keys; rotate both
vaults of each organization it lists after the upgrade:

```sql
SELECT k.organization_id, k.id, k.label,
  EXISTS (SELECT 1 FROM org_vault_key_wraps w
    WHERE w.user_encryption_key_id = k.id) AS credentials_vault,
  EXISTS (SELECT 1 FROM org_env_vault_key_wraps w
    WHERE w.recipient_kind = 'machine' AND w.recipient_id = k.id) AS env_vault
FROM user_encryption_keys k
WHERE k.kind = 'machine' AND NOT EXISTS (
  SELECT 1 FROM robot_account r
  WHERE r.user_encryption_key_id = k.id AND r.revoked_at IS NULL);
```

**Rate limits.** `/api/auth/*` is now limited per IP address. Check that no other Worker in your account uses
the namespace ids 7204101 and 7204102, or set your own (see [Notes](#notes)).

**Rollouts.** The rollout of an update can only be changed while it is what devices receive; an older one
answers 409. To withdraw an old release, use `better-update update rollback`.

**New refusals.** The server answers 400 to:

- a signed update whose `sig` is not canonical base64 with padding;
- a new channel whose name has whitespace around it or a control character, also when publishing would create
  the channel;
- vault access for a person who is not Developer or higher on any project.

In the new CLI, `init` refuses an `app.json` with comments or other JSON5 syntax, and `env pull` a value that
needs quotes and ends in a backslash. `update embedded:delete` now also deletes the patches of that baseline.

**Migrations 0114 and 0115** rebuild the device and project search and add indexes. They change none of your
data, and they take longer the more devices, updates and builds you have.

### After the upgrade

- Everyone runs `better-update login` once.
- Read the Members page of each organization. Someone who was removed earlier may still be listed, because
  only one of their two rows was deleted then. The audit log has what the migrations dropped:
  `SELECT organization_id, action, metadata FROM audit_logs WHERE actor_email IN ('migration:0112', 'migration:0113');`
- For each organization with entries from `migration:0112`, an admin runs `better-update credentials access
  rotate` and `better-update credentials env-vault rotate`. Nothing is blocked until then, but do it at once if
  a robot secret may have leaked. Rotation does not recall what a robot downloaded: after a real leak, also
  replace the certificates and keystores.
- Once a `bad` asset was repaired by a new publish, purge `assets/<hash>` on the asset host, where it is cached
  for a year. Wait at least two hours after the deploy, until upload URLs issued by the old server have
  expired.
- An organization that ever ran `credentials access recovery rotate` with an older CLI runs it once more with
  the new one: before, the new recovery key did not open the env vault.
- Upload again any provisioning profile whose stored bundle id starts with an App ID prefix
  (`ABCDE12345.com.example.app`).

### Changes that arrive with the CLI

Upgrade laptops and CI at the same time.

- **`fingerprint` runtime policy.** The hash, and with it the runtime version, can change for these projects:
  - The app config reads variables pulled for the environment. The hash now includes them, as the native
    build's already did. Only apps built without them, for example from Xcode, need a new build.
  - A generated `ios/` or `android/` is present but ignored by git (a local prebuild). It no longer counts.
  - A bare project whose `.xcodeproj` lies deeper than directly in `ios/`, such as `ios/App/App.xcodeproj`.
  - A bare Android project with `android/app/build.gradle.kts` instead of `build.gradle`.

  The new hash is the one `expo-updates` computes in the app, so these apps may have missed every update until
  now, and the next publish reaches them. Make it a small `--rollout-percentage` and watch it. Publish again
  instead of promoting an older update: that one keeps its old runtime version. A config that reads
  `EAS_BUILD_*` or `BETTER_UPDATE_BUILD_*` still cannot match, because only a build sets those.

- **Values that went through an older `env pull`.** An older CLI stored the escapes of a pulled file as text
  when the file was pushed back. A value with a quote, backslash, `$` or line break that made such a round trip
  may be wrong: check it with `env get <KEY> --include-sensitive` and set it again.
- **`app-store privacy` commands** sign in with an Apple ID and no longer accept `--asc-api-key-id`. They are
  meant for a developer machine. Do not copy an Apple ID session into CI: it acts as you across the account.
  The `app-review` commands no longer accept `--asc-api-key-id` either. They always ignored it.
- **`credentials sync pull`** takes only what is configured for this project, or a single credential not tied
  to another one. In CI it exits 5 when several match and writes nothing: run `credentials configure`, or pass
  `--profile` or `--platform`. Check existing `credentials.json` files in organizations with several apps,
  because an earlier pull may have written another app's keys.
- **`--json` output** is one document per command. In `builds install-link` read `artifactUrl`, `installUrl`
  and `expires`; the old label keys go away in the next minor release. `fingerprint compare` lost `hasSources`,
  and `fingerprint generate` no longer prints source contents.
- **`submit`** exits 5 when no iOS upload credentials are configured, because nothing was uploaded. If a job
  runs it without them on purpose, for example on forks, make that step conditional. `build --auto-submit` now
  fails before an iOS build that App Store Connect cannot take, such as an ad-hoc one.
- **Android versions from `eas.json`.** An override that cannot be applied safely, such as one over a computed
  version or a flavor's own, now leaves the native files alone with a warning. Before, it could patch the wrong
  place. Read the warnings of the first build.
- **`build` and `update publish`** now refuse when `git status` itself fails, for example with "dubious
  ownership" in a CI container that runs as another user. Fix the checkout (`git config --global --add
  safe.directory <path>`), or pass `--allow-dirty`.
- **Dropped connections.** A change whose answer was lost is no longer sent a second time, because the server may
  have applied it, except for steps that the server accepts twice, such as finishing an upload. The command
  fails and says so: check, for example with `update list`, before you run it again. A request without an answer
  now fails after 60 seconds instead of about five minutes.
- **A damaged `~/.better-update/identity.json`** stops the vault commands with its path. Before, `identity
  create` replaced it. Restore the file from a backup if you have one, because it is the device's only key.
- **`eas.json` values that are not accepted**, such as a misspelled `distribution`, are now named in a warning.
  Booleans and numbers in a profile's `env` reach the build as strings; before, they were dropped.
- **react-native-config builds** fail when the staged `.env` cannot be written, instead of shipping the
  committed values. A variable whose value has a line break inside is left out, and the build log names it.
- **`update republish --branch` or `--channel`** refuses when the newest update was pulled to 0%. Name the
  source with `--group` or `--update`.

## Notes

- **Rate limits.** Sign-in and CLI login routes take 20 requests per 10 seconds per IP
  address, the rest of `/api/auth/*` 100. They run on two Workers rate-limit bindings,
  `BU_RATE_LIMIT_STRICT_NAMESPACE` (7204102) and `BU_RATE_LIMIT_GENERAL_NAMESPACE`
  (7204101). A namespace id is any whole number no other Worker in your account uses,
  otherwise the counters are shared; `off` drops that limit. The counters are kept per
  Cloudflare location and are approximate. The management API, robots, manifests and
  downloads are not limited: add a zone-level rate limiting rule if you need one there.
- **Replacing an owner who has left.** Ownership cannot be transferred in the console.
  After a backup, run `UPDATE "member" SET "role"='owner' WHERE "organization_id"='<id>'
  AND "user_id"=(SELECT "id" FROM "user" WHERE "email"='<email>');`. The person must
  already be a member, and still needs vault access from a member who has it.
- **Deleting an organization** removes its projects, builds, updates, credentials and
  robots in one step and cannot be undone; installed apps get no more updates. Only the
  owner can do it, with a sign-in from the last 24 hours. Take a D1 backup first. The
  Worker logs who deleted it, and any storage it could not clean up.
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
  in local development. The host alone does not enable unlocking: the server
  worker also needs these secrets, each set with
  `bunx wrangler secret put <NAME> --name better-update-server`:
  - `WEBAUTHN_RP_ID`: the vault host, e.g. `vault.example.com`.
  - `WEBAUTHN_ORIGINS`: comma-separated origins, e.g. `https://vault.example.com`.
    Set it together with `WEBAUTHN_RP_ID`: the allowed origin comes from this
    setting and never from the request, so without it the vault host is refused.
  - `WEBAUTHN_COOKIE_DOMAIN`: the parent domain both hosts share, e.g.
    `.example.com`, so the vault origin receives the dashboard session. Setting it
    signs everyone out once.
  - `WEBAUTHN_RP_NAME`: optional name shown in the passkey prompt
    (`Better Update` by default).

  Unlocking the env vault in a browser needs Chrome or Edge 140, Firefox 133, Safari 18.2, or newer.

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
