# Credentials: signing vault + E2E encryption

Signing material (keystores, distribution certs, provisioning profiles, APNs/ASC keys, etc.) lives on
the better-update server **end-to-end encrypted** (age + per-user keypairs): the server only ever
stores ciphertext, and decryption keys never leave your device. `build` downloads + decrypts what it
needs on demand, so credentials don't have to live on every developer's laptop.

Bare `better-update credentials` (or `credentials manager`) launches an interactive
platform → category → action wizard — handy when you don't remember the exact subcommand.

## Signing material

```bash
better-update credentials list [--platform <ios|android|macos>] [--type <type>]
# columns: ID | Name (the --name label) | Identifier (key alias / cert serial / …) | Platform | Type | Cert type | Created | SHA-1
better-update credentials view <id> --type <type>            # metadata, no secret (keystore view shows all fingerprints + certificate expiry)
better-update credentials download <id> --type <type> [--output <path>]   # decrypt via vault session → file (default ./<id>.<ext>)
better-update credentials delete <id> --platform <ios|android|macos> --type <type>
better-update credentials remove [--platform <ios|android|macos>] [--type <type>] [--yes]   # interactive picker
```

### Upload

```bash
better-update credentials upload --platform ios --type distribution-certificate \
  --name "App Store distribution 2026" --file ./AppStore.p12 \
  --password "p12-password" --apple-team-identifier ABC123XYZ

better-update credentials upload --platform macos --type macos-certificate \
  --name "Developer ID Application" --file ./DeveloperID.p12 --password "p12-password"

better-update credentials upload-asc-key --p8 ./AuthKey_XXXX.p8 --key-id <id> --issuer-id <id>
# Individual API keys (Users and Access → Integrations → Individual Keys) have no issuer: omit --issuer-id
better-update credentials upload-asc-key --p8 ./AuthKey_XXXX.p8 --key-id <id>
```

Pass `--apple-team-identifier` with an ASC key: a key stored without its team cannot issue certificates
or profiles in the interactive flows.

`--type` values and their required extra flags:

| Platform | `--type`                     | Required extras                                                             |
| -------- | ---------------------------- | --------------------------------------------------------------------------- |
| iOS      | `distribution-certificate`   | `--password` (Apple Team ID is derived from the cert)                       |
| macOS    | `macos-certificate`          | `--password` (Apple Team ID is derived from the cert)                       |
| iOS      | `provisioning-profile`       | (none)                                                                      |
| iOS      | `push-key`                   | `--key-id`, `--apple-team-identifier`                                       |
| iOS      | `asc-api-key`                | `--key-id`; `--issuer-id` for a team key, omit for an individual key        |
| iOS      | `push-certificate`           | `--password` (`--bundle-identifier` only if not derivable from the cert CN) |
| iOS      | `apple-pay-certificate`      | `--password`, `--merchant-identifier`                                       |
| iOS      | `pass-type-certificate`      | `--password`, `--pass-type-identifier`                                      |
| Android  | `keystore`                   | `--password`, `--key-alias`, `--key-password`                               |
| Android  | `google-service-account-key` | (none)                                                                      |

`--name` is a free-form label shown as the **Name** column of `credentials list`. It is persisted for
keystores and ASC API keys (separate from the key alias / internal identifier), so use a distinct
`--name` to tell apart credentials that share an internal id — e.g. white-label Android keystores that
all reuse a single shared key alias such as `upload`.

**iOS vs macOS certificates**: both are `.p12` files stored in the same place, but a macOS
certificate signs no iOS build and vice versa, so they are separate credential types. The CLI reads
the kind off the certificate's own subject (`Certificate type` column of `credentials list`) and
**rejects** an upload filed under the wrong one, naming the flags to use instead. The macOS kinds are
`DEVELOPER_ID_APPLICATION`, `DEVELOPER_ID_INSTALLER`, `MAC_APP_DISTRIBUTION`,
`MAC_INSTALLER_DISTRIBUTION` and `MAC_APP_DEVELOPMENT`; everything else is iOS. macOS certificates
are org-scoped only — they bind to no bundle configuration, and the server refuses to bind one to an
iOS bundle configuration. A stored `DEVELOPER_ID_APPLICATION` cert is what `macos sign` /
`macos notarize` consume (see `references/cli.md#macos`).

A development certificate stored before its kind was recorded, or uploaded by an older CLI, is stored as
a distribution certificate. The CLI still recognises it when a stored development profile names it, and
nothing needs doing. Otherwise keep a copy with `better-update credentials download`, remove it with
`better-update credentials remove`, then upload it again: uploading without removing it first fails with
409, because the serial number already exists. Removing it unbinds it from every bundle configuration and
profile that uses it, so set those up again afterwards.

Uploading a keystore runs `keytool -list -rfc` locally and records the signing certificate's MD5 /
SHA-1 / SHA-256 fingerprints and its **expiry** alongside the encrypted keystore — the server never
sees the keystore bytes, so only the CLI can read them. Keystores uploaded by an older CLI show no
expiry on the dashboard until they are uploaded again.

**Auto-bind on create**: when an upload/generate runs inside a linked project, the CLI passes the
linked `projectId` and the new credential (or its Apple team) is **bound to that project** in the
same request (see "Credential→project bindings" below). A project Maintainer can therefore add CI
credentials without an org admin. A plain member creating a brand-NEW team/credential outside any
project context gets a 403; uploading under an existing already-bound team needs nothing extra.

### Credential→project bindings

Org credentials are usable in a project only when **bound** to it — unbound credentials are
org-admin-only, and `build` / `build-credentials resolve` hard-fails (for admins too) when the
resolved Apple team or upload keystore is not bound to the target project. Admins manage bindings
with:

```bash
better-update credentials bindings list [--project <id>]
better-update credentials bindings plan [--apply]
better-update credentials bindings add appleTeam <team-uuid> [--project <id>]
better-update credentials bindings remove androidUploadKeystore <keystore-id> [--project <id>]
better-update credentials bindings add appleTeam <team-uuid> --all-projects
better-update credentials bindings remove appleTeam <team-uuid> --all-projects
```

Resource types: `appleTeam` (cascades to every child credential and the team's registered devices),
`ascApiKey` (team-less keys only), `googleServiceAccountKey`, `androidUploadKeystore`. `--project`
defaults to the linked project. Full access model: `references/access-control.md`.

**Bind to all projects**: `--all-projects` creates an **org-wide** binding — the credential is
usable in every project of the org, **including projects created later** (no re-binding needed when
a new project appears). `bindings list` shows these with scope `all projects`; the dashboard shows
an "All projects" chip and offers the same toggle in the credential's "Manage projects" dialog.
`remove --all-projects` only drops the org-wide binding — explicit per-project bindings (if any)
keep applying. An org-wide-bound `appleTeam` covers all of its child credentials and devices in
every project, exactly like per-project bindings. Only an org admin can delete a credential bound this way,
and any member who creates a project can download it, **protected or not** (decrypting still needs vault
access): bind one that must stay restricted to named projects.

**Bulk re-bind with `plan`**: `bindings plan` derives, from the org's existing iOS bundle
configurations and Android build-credential groups, which bindings those configs rely on, and shows
each as `✓ bound` / `✗ missing` with a `N missing of M` summary. `--apply` then binds every missing
item (idempotent — safe to re-run). Typical use: right after upgrading to the binding model every
credential starts unbound (admin-only), so an org admin runs
`better-update credentials bindings plan --apply` once instead of hand-copying UUIDs into
`bindings add`. Org admin only.

## Generate (create in-place instead of uploading)

All Apple ASC calls run **from your machine** (the server hands out the decrypted `.p8` only for the
duration of the request) so you avoid Apple rate-limiting Cloudflare's shared egress IP.

```bash
# Android: fresh upload keystore via keytool, stored server-side
better-update credentials generate keystore \
  --alias upload-key --store-password "..." --key-password "..." \
  --common-name "MyApp" --organization "Acme Inc" [--name "MyApp upload key"] [--validity-days 10000]

# Apple signing cert: builds the CSR locally, requests a fresh .p12 from the ASC API, uploads it.
# --type distribution|development = iOS; developer-id = macOS Developer ID Application (signs apps
# distributed outside the Mac App Store; Apple only lets the team's Account Holder create these);
# mac-app-store|mac-installer|mac-development = Mac App Store certificates.
# A stored developer-id cert is what `macos sign` / `macos notarize` consume (see references/cli.md#macos).
# Developer ID *Installer* has no ASC creation path — export it from Keychain Access and upload it
# with `credentials upload --platform macos --type macos-certificate`.
# At Apple's per-type cert limit, offers an interactive revoke + retry.
better-update credentials generate distribution-certificate [--asc-key-id <id>] \
  [--type distribution|development|developer-id|mac-app-store|mac-installer|mac-development]

# iOS provisioning profile via ASC API. Needs a distribution cert + ASC API key for the same team.
# --asc-key-id omitted → interactive team-labeled picker over stored keys (+ create from Apple ID).
better-update credentials generate provisioning-profile \
  [--asc-key-id <id>] --cert-id <distribution-certificate-id> \
  --bundle com.example.app --distribution APP_STORE [--device-ids id1,id2]

# iOS APNs auth key (.p8). Apple's public API can't create APNs keys, so this uses the Developer
# portal session (Apple ID + 2FA, interactive). Created on Apple, downloaded once, E2E-encrypted
# locally, uploaded. Use --method upload / --p8 <path> to upload one you already have (CI path).
better-update credentials generate push-key [--method apple-id|upload] [--p8 <path>] [--asc-key-id <id>] [--skip-portal-hint]

# iOS ASC API key (.p8) via Apple ID login (2FA, interactive) — no manual download. Mirrors what
# `eas submit` does: created on the iris/v1 endpoint the cookie session authenticates, downloaded
# once (retried while Apple propagates the new key), E2E-encrypted locally, uploaded. The result is a
# normal asc-api-key credential usable for certs/profiles/device sync/build upload. --role defaults
# to ADMIN (APP_MANAGER = least privilege). One-time prereq: the Account Holder must agree to the API
# Terms under App Store Connect → Users and Access → Integrations, else Apple rejects the create.
# --nickname is the name shown in App Store Connect; Apple caps it at 30 chars, so longer values are
# truncated (the default is a short timestamped name well under the cap).
better-update credentials generate asc-key [--role ADMIN|APP_MANAGER] [--name] [--nickname]

# Apple Pay Merchant ID. Token-first: a configured ASC API key (--asc-api-key-id, or the eas.json
# submit profile's ascApiKeyId; --profile defaults to production) registers it headlessly via the
# public ASC API (POST /v1/merchantIds) — no interactive picker. No key configured (or the key fails
# to open before anything is created on Apple) → Apple ID login (2FA), as before.
better-update credentials generate merchant-id --identifier merchant.com.example.app [--bundle-identifier com.example.app] [--asc-api-key-id <id>] [--profile <name>]

# Google service account JSON key
better-update credentials generate gsa-key [--file <path>] [--purpose fcm|play] [--skip-portal-hint]
```

`AD_HOC`/`DEVELOPMENT` profiles cover **all enabled devices of the team** by default: the CLI
pull-reconciles Apple's device list into better-update, registers better-update-only devices on the
portal, and fingerprints the roster's UDIDs so the server can detect drift. `--json` lists devices the
profile cannot cover in `unprovisionableDevices`. Pass `--device-ids` (device
row ids) only to hand-pick a subset — such profiles are stored _unmanaged_ and never auto-regenerate.
APNs push keys and ASC API keys
are created via **Apple ID login (2FA), not the ASC API** — `generate asc-key` bootstraps the very
credential the other ASC-API generators consume, so it needs no pre-existing `--asc-key-id`. Merchant
IDs prefer a configured ASC API key and only fall back to Apple ID login. Apple caps
a team at 2 APNs keys; at the limit the CLI offers an interactive revoke + retry. Omitted args fall back
to interactive prompts where sensible.

Apple hands out a new private key once. When the CLI created one but could not store it, it saves the key
in the current directory, readable only by you (`.p12` with a separate `.p12.password`, or `.p8`), and
prints the command that stores it. Run that, then delete the files.

## Regenerate / configure / sync

```bash
better-update credentials regenerate-profile [--bundle <id>] [--distribution ad-hoc|app-store|development|enterprise] [--all]
better-update credentials configure [--platform <ios|android>] [--bundle <id>] [--android-package <pkg>] \
  [--distribution ad-hoc|app-store|development|enterprise] [--rebind] \
  [--bind-push-key <id>] [--bind-asc-key <id>] [--bind-fcm-gsa <id>]
better-update credentials sync push [--platform ios|android|all]                               # local credentials.json → server
better-update credentials sync pull [--platform ios|android|all] [--profile <name>] [--keys-dir <dir>] [--skip-gitignore]   # server → local credentials.json
```

- `regenerate-profile` re-issues provisioning profiles via the ASC API (`--all` does every iOS bundle
  config). The CLI also auto-regenerates an `AD_HOC`/`DEVELOPMENT` profile during `build` when the
  registered device roster changed. Staleness compares SHA-256 fingerprints of the roster's **UDIDs**
  (normalized + deduped) — the server hashes its enabled devices for the team, the CLI hashes the
  roster it baked into the profile. If builds keep reporting a stale profile, run
  `devices sync --apple-team-id <uuid>` then `credentials regenerate-profile` once to reset the
  baseline; hand-picked (`--device-ids`) profiles are unmanaged and never flagged stale.
  Regeneration prefers the bundle's bound ASC API key (headless JWT); when none is bound but the org
  holds one for the config's team, an interactive run offers to **bind it in place** before falling
  back to Apple ID + 2FA login. If the team has no stored key at all, the Apple ID fallback then
  offers to **create an ASC key from that very session and bind it** — so the login it just performed
  is the last one. The Apple ID setup path (`build` first-run wizard) makes the same offer. With
  `--all`, both offers are asked **once per run** (bind answers remembered per Apple team and applied
  to the remaining bundle configs), not once per bundle.
- **A run that cannot prompt (`--non-interactive`, `--freeze-credentials`, CI) still regenerates**, as
  long as _some_ ASC API key exists for the bundle's Apple team: no binding, no prompt, no Apple ID —
  the key is picked exactly the way the server resolves it (bundle's own binding, else the team's
  newest key) and used for that run only, so the config's binding is never silently rewritten. Only a
  team with **no stored key at all** fails, telling you to run `credentials upload-asc-key` (or
  `credentials generate asc-key` interactively) once. Stale ≠ missing: a moved device roster no longer
  breaks a CI build that has the key to fix it.
- `configure` is the non-build wizard to bind/rebind which credential each bundle/package uses. When
  it (or the `build` first-run wizard) walks multiple signed targets (main app + extensions), the
  shared answers — setup path, distribution certificate, ASC key — are asked once for the first
  target and reused; only the per-bundle provisioning-profile questions repeat.
- `sync` bridges a local `credentials.json` (EAS-style) with the server vault. `sync pull` takes what is
  configured for **this** project, or else a single credential that is not tied to another project, never
  the newest in the organization:
  - `--profile <name>` picks the iOS distribution type from that eas.json build profile. An app with both
    app-store and ad-hoc credentials needs it in CI.
  - Several candidates: it asks. Without prompts it exits 5, lists them and writes nothing. Run
    `credentials configure` for the project, or pass `--profile` or `--platform`.
  - An ambiguous push, App Store Connect or Google key is left out with a warning (`warnings` in `--json`).
    `--platform all` also skips, with a warning, a platform the project names no app id for.
  - An existing `credentials.json` is merged: other sections and unknown keys stay.
  - `--keys-dir` must be inside the project unless `--skip-gitignore` is passed.
  - Credentials of a protected Apple team need a maintainer to run `credentials configure` first. A pull
    also stops while a vault rotation is pending, as builds do.
- A headless build sets up app extensions the server does not know yet, when the main app has an App Store
  Connect key: they get the main app's certificate. An App Clip's App ID must exist first
  (`credentials bundle-id create --app-clip`), every bundle must be bound to the main app's certificate, and
  `--freeze-credentials` still fails instead of creating anything.

## Revoke

```bash
better-update credentials revoke distribution-certificate --id <id> [--asc-key-id <id>] [--keep-local]
better-update credentials revoke push-key [--id <local-id>] [--keep-local]
better-update credentials revoke asc-key [--id <local-id>] [--keep-local]
```

For `revoke distribution-certificate`, the id is the **`--id` flag** (not a positional). `--asc-key-id`
defaults to the stored key of the certificate's Apple team; the command asks when there are several, or
only keys without a team, and fails when only other teams have keys. `revoke push-key` and `revoke asc-key`
without `--id` always ask for confirmation, so CI must pass `--id`, which runs without a prompt.

`--keep-local` revokes upstream on Apple but keeps the stored record. A credential Apple no longer lists is
deleted locally only when the team that was asked is known to own it. Otherwise the command fails and keeps
the stored copy, because the credential may still be live on its own team.

A credential bound to all projects can only be deleted by an org admin. For anyone else the command stops
before it revokes anything: ask an admin to run it, or pass `--keep-local` to revoke it only at Apple and
let an admin delete the stored copy.

## First-build interactive binding

When `better-update build` runs against a project with no credentials bound yet, it prompts to:

- **Android**: register the package, then generate a new keystore (via `keytool`) or pick an existing
  one, and bind it as the default group.
- **iOS**: pick a distribution certificate (or generate one via the ASC API) + ASC API key, then
  reuse or generate a provisioning profile, then save the bundle configuration.

Re-runs reuse what's bound; the prompt only fires when something is missing. Pass `--freeze-credentials`
to fail fast instead of prompting (CI).

## E2E vault: identity, devices, access, lock

These manage who can decrypt the vault and the local cached-key session. The vault is per-org; each
human + device has its own age keypair (a "recipient").

```bash
# Your encryption identity (this device's key)
better-update credentials identity show                  # active recipient + fingerprint (default action)
better-update credentials identity init [--label]        # bootstrap the org vault + offline recovery key (first time)
better-update credentials identity create [--label]      # make + register this device's key
better-update credentials identity register [--label]    # re-register an existing identity
better-update credentials passphrase change              # change this device's passphrase; re-seals device identity + (if enrolled) account key

# Org-owned, PROJECT-scoped CI identity (bearer auth + vault identity in one) — see below
better-update credentials robot create [--name] [--no-grant] \
  [--project <projectId>] [--role maintainer|developer|reporter]  # mint + grant (credentials + env vault), prints BETTER_UPDATE_ROBOT once
better-update credentials robot list                           # active org's robots you may see (id, project + role)
better-update credentials robot update <id> [--name <name>] [--role maintainer|developer|reporter]
#                                                              # rename / change role in place (project fixed; audit-logged)
better-update credentials robot rotate <id> [--identity <key>] # re-mint the bearer only
better-update credentials robot revoke <id> [--yes]            # bearer stops auth; then rotates the vault(s) it held access to
better-update credentials robot grant-env <id>                 # enroll an existing robot into the env vault (post-cutover; idempotent)

# Credential→project bindings (org admin) — where org credentials may be used
better-update credentials bindings list [--project <id>]
better-update credentials bindings plan [--apply]        # bindings existing configs rely on; --apply binds the missing ones
better-update credentials bindings add <resourceType> <resourceId> [--project <id>]
better-update credentials bindings remove <resourceType> <resourceId> [--project <id>]
#   resourceType: appleTeam | ascApiKey | googleServiceAccountKey | androidUploadKeystore
#   --project defaults to the linked project from the local context

# Your devices
better-update credentials device list                    # your device keys (active marked)
better-update credentials device link [<device>] [--yes] # self-link another of your devices to BOTH vaults (credentials + env)

# Who can decrypt (org recipients) — owner/admin operations
better-update credentials access list
better-update credentials access grant <recipient> [--yes]      # grants BOTH vaults post-cutover (credentials + env)
better-update credentials access grant-env <recipient> [--yes]  # env vault only — backfill a recipient granted before `grant` covered both (idempotent)
better-update credentials access revoke <recipient> [--yes]     # removes it from every vault it can open and rotates those
better-update credentials access rotate [--yes]          # rotate the credentials vault key
better-update credentials access recover [--key AGE-SECRET-KEY-…]   # restore this device on both vaults with the offline recovery key (hidden prompt without --key)
better-update credentials access recovery rotate [--yes]            # mint a new offline recovery key for both vaults

# Local cached-key session (so you aren't prompted every command)
better-update credentials unlock [--duration 15m|2h|1h30m]   # cache the vault key (and the env-vault key, post-cutover) in the OS keychain (default 15m, max 24h)
better-update credentials lock                               # clear both cached keys
better-update credentials status                            # is the vault unlocked? remaining TTL
```

The cached key is **per organization**: `unlock`, `lock`, and `status` all act on the org this CLI
session is currently switched to, and each org keeps its own keychain entry — so bouncing between
orgs with `org switch` never re-prompts, and never hands one org's key to another. `org switch` also
locks the org you just left. Set `BETTER_UPDATE_NO_CACHE=1` to opt out of caching entirely and be
prompted every command.

The credentials vault and the env vault cache **independently**, but a single command that needs both
(`access grant`, `account create`, a build that reads credentials then env values) still asks for the
passphrase **once**: the opened identity is reused in memory for the rest of that run.

A command that says the device identity "cannot be read" or "cannot be used" has found
`~/.better-update/identity.json` with wrong permissions, damaged, or written by a newer CLI. The file may
hold the only copy of this device's key: fix its owner or permissions, restore it, or upgrade the CLI.
`identity create` refuses to replace it. Remove it only when the key is given up.

Typical onboarding: `identity init` (first person in the org) → teammates run `identity create` and
an owner runs `access grant <recipient>` → each person `unlock`s to cache their key for a session.
Post-cutover, `access grant` wraps **both** vault keys (credentials + env) to the recipient
(best-effort on the env half: a failure prints the `access grant-env` command to run later). A device
that can read credentials but hits _"This device isn't an env-vault recipient"_ on `env` commands was
granted before this — backfill it with `access grant-env <recipient>`. When someone leaves, run
`access revoke <recipient>`: it rotates both vaults, so no separate rotate is needed. After removing a
member in the dashboard, the server asks for `access rotate` (and `env-vault rotate`) instead.

- A 409 from `access rotate` or `env-vault rotate` that says values or recipients changed means someone
  wrote at the same time. Nothing was changed: run it again.
- A rotation that says stored secrets do not open with the current key lists them. What was stored under
  another key cannot be recovered. If the error says that some were stored under the current version, try
  the rotation on another device with vault access first. Then delete each as printed, run the rotation
  again, and store them again.
- For an environment variable in that list, the unreadable part may be only an old revision. Save the
  current value first: `env get <KEY> --environment <name> --include-sensitive`, or reveal it in the web
  console if it is a global variable or `env get` fails on another one. Then delete the variable itself:
  a new value keeps the unreadable revision.
- An older CLI's `recovery rotate` covered only the credentials vault. An organization that used it must
  run `access recovery rotate` once more, or the new recovery key does not open the env vault.

### CI / robot accounts (`BETTER_UPDATE_ROBOT`)

A CI runner authenticates with **one** org-owned secret, long-lived and set as a masked + protected
CI variable — nothing is generated on the runner. A **robot account** bundles both halves a runner
needs into a single credential:

- a **bearer secret** for HTTP/API auth (what used to be a separate API key), and
- an **age private key** registered as a **machine** recipient and granted vault access — this
  unlocks cert/profile/ASC key **non-interactively** (no passphrase), because a machine key carries
  no passphrase and the CLI uses it raw.

Both are generated together and returned as one opaque `BETTER_UPDATE_ROBOT` value the CLI can split
internally for either purpose. Neither half is stored server-side beyond its hash/public key, so it's
**not** tied to any runner — mint it **once from an admin device** (where the vault is already
unlocked) and reuse it across every ephemeral VM/container — do **not** run `identity create` on the
runner:

```bash
# On your dev machine (a Maintainer of the project, vault unlockable), inside the linked project:
better-update credentials robot create --name gitlab-ci --role developer
#   → generates an age keypair + a bearer secret, registers the keypair as a `machine`
#     recipient, grants it vault access, and prints the bundled credential ONCE.
#   Copy that value into the BETTER_UPDATE_ROBOT CI variable (masked + protected).
#   --project <projectId> overrides the linked-project default; --role defaults to developer.
#   Pass --no-grant to register without granting (grant later with `access grant <fingerprint>`).
```

Because the keypair is generated in-process, there is no third-party public key to verify, so
`robot create` grants vault access directly without the out-of-band fingerprint confirmation that
`access grant` requires.

Minting only takes **Maintainer on the project**; the vault **grant** additionally takes an **org admin who
is a vault recipient** (`vaultAccess:*` is an org-admin rule). A plain Maintainer running `robot create`
still gets the robot and the one-time bundle — the grant step degrades to _"Registered but not granted"_
and prints the `credentials access grant <vault-key-id>` command for an org admin to run later. The
argument is the robot's **vault key**, not the robot id: `Vault key id` in the output,
`userEncryptionKeyId` in the `--json` of `robot create` and `robot list` (the plain `robot list` table does
not show it), or the key's fingerprint. In short: a Maintainer can mint an OTA-publishing robot; making it
credential-decrypting takes an admin.

The vault is unlocked **before** the robot is minted. If this device holds vault access but cannot
unlock it — locked with no way to prompt (a script, `--json`, CI=1, for example right after a
rotation cleared the cached key), or a mistyped passphrase — `robot create` **fails and creates
nothing**: run `credentials unlock` first, or pass `--no-grant`. With `--json` the result is a single envelope: the credential is `data.robotEnv`, and
`data.granted` / `data.envGranted` are false with the reason in `data.grantError` /
`data.envGrantError` when a grant did not happen.

Post-cutover orgs keep env-var values under a **separate env vault**, so credentials-vault access
alone does not decrypt env vars in CI — `robot create` therefore also self-links the new robot as an
env-vault recipient (best-effort: if that part fails you get a warning plus the `grant-env` command
to run later, never a lost bundle). For a robot minted **before** this existed — the one whose
`env pull` / build-time env export fails with _"This device isn't an env-vault recipient"_ — enroll
it from an env-recipient admin device:

```bash
better-update credentials robot grant-env <id>   # idempotent — re-running reports "already a recipient"
```

**One robot = one project + one project role** (GitLab project-access-token shape; see
`references/access-control.md`). The **project** is fixed at creation — there is no `robot grant` /
`robot revoke-access`, and moving a robot to another project means minting a new one and revoking
the old. The **name and role** can be changed in place with
`credentials robot update <id> [--name <name>] [--role <role>]` — or from the project's Robot
accounts page in the dashboard (Maintainer+ on its project either way; a rename also relabels its
vault identity, and every change is written to the org audit log as `robotAccount.update` with the
previous + new values). The robot authenticates as an org _member_ holding
exactly that one project membership: nothing org-level (members, webhooks, org env-var writes,
project creation), though org-global env-var READS work with developer+. A typical CI robot is a
`developer` (or `maintainer`, if it must publish into protected environments) on the project it
ships.

Revoke a robot with `credentials robot revoke <id>`. Its bearer stops at once, the server drops its vault
access and revokes its key, and the CLI then rotates each vault it could open. **Until that rotation,
credential downloads (and env reads) stop for the whole organization**, builds included; without `--yes`
the command warns first and, when prompts are allowed, asks before it revokes. A run without prompts (CI,
`--json`, `--non-interactive`) is not asked and revokes. Deleting the robot's project does the same on the
server.

- A caller who is not an org admin gets exit 0 with `rotationPending: true` and the `commands` an admin
  must run.
- When a rotation fails half way, the command exits non-zero and names those commands. Run them; do not
  run `robot revoke` again, because the robot is already gone.
- Rotation does not recall what the robot already downloaded. After a real leak, also replace the
  certificates and keystores.

Rotate its bearer alone with `credentials robot rotate <id>` (its
vault identity is left untouched); pass `--identity <its current age private key>` to get a fresh
full `BETTER_UPDATE_ROBOT` bundle back. The flag requires the key as its value (a bare
`--identity` errors before rotating) — the server never stores the private key, so it cannot be
regenerated: extract it from the robot's original `BETTER_UPDATE_ROBOT` value, which is
base64url-encoded JSON (`{version, bearer, identity}`).
Robot management (create/update/rotate/revoke) takes Maintainer+ on the robot's project (org
admin/owner implicitly). `robot list` shows every visible robot with its id, project + role.

**Migrating from `BETTER_UPDATE_IDENTITY` + `BETTER_UPDATE_TOKEN`:** the old dual-secret setup
(a standalone `identity create-ci` machine key paired with a dashboard API key) is gone — the API
key feature was removed outright. An org that already minted a machine key this way keeps decrypting
the vault unchanged (it was carried forward as a vault-only robot with no bearer yet); run
`credentials robot rotate <id> --identity <its BETTER_UPDATE_IDENTITY value>` once to mint it a
bearer and get a single `BETTER_UPDATE_ROBOT` value to replace both old CI variables with.

## Browser env-vault access (account keys)

The org has **two** vaults, set up together when the vault is first bootstrapped (`identity init`) —
orgs are **born forked**, so there is no separate "migrate" step:

- **Credentials vault (CV)** — keystores/certs/profiles/keys. CLI-only, zero-knowledge.
- **Env vault (EV)** — env-var values only, with a **separate key**. Reachable from the browser
  (the vault origin, an origin separate from the dashboard) via a per-user **account key**, so a
  key a browser can obtain still cannot open signing credentials.

Editing env values from the web needs three things per user: an **account key**, a **passkey**, and an
admin **grant** of env access to that account key. The account key and the grant each have a browser
path now — a genuinely web-only user never touches the CLI.

```bash
# Per USER (CLI path): enroll your account key — the env-vault recipient the browser unwraps env with.
#   Seals the escrow under THIS DEVICE's identity passphrase (the "one passphrase" promise on the CLI),
#   and self-links it to the EV immediately (you already hold the env key via your device).
better-update credentials account create
better-update credentials account show                 # fingerprint + status (default action)
better-update credentials account link                 # (re)grant your existing key env access after a rotation
better-update credentials account reseal               # repair the escrow after a passphrase change elsewhere

# Per ORG (owner/admin): manage the env vault key.
better-update credentials env-vault status             # env-vault version + rotation state
better-update credentials env-vault rotate             # rotate the EV key (e.g. after revoking a member)
```

**Web path (no CLI):**

- **Self-enroll an account key** — on the vault origin, the env-vars view shows **Set up vault
  access** when you have no account key. You pick **your own passphrase** (it is generated + sealed in
  the browser and never sent to the server). A web-enrolled user has no device identity, so this
  passphrase is an **independent secret** — _not_ the "one passphrase" the CLI path ties to the device
  identity. There is no recovery if you forget it; re-enroll (or `account reseal` on the CLI).
- **Admin grant** — an admin opens **Vault access** on the vault origin, unlocks their own env
  vault, and clicks **Grant env access** next to a member's pending account key. The browser wraps the
  EV key to that account key (the admin must hold the unlocked EV key — the server enforces
  `vaultAccess:create`). Equivalent to the CLI self-link, but for another user. Granting CV
  (credentials) access stays CLI-only.

**Web unlock flow** (on the vault origin): the dashboard session carries over (shared cookie),
then **Unlock env vault** runs a WebAuthn **passkey step-up** + your **account passphrase** to unwrap
the EV key in the browser; from there you reveal/edit/create/delete env values, each encrypted client
side. A passkey can be enrolled inline from that dialog ("Add a passkey", Touch ID / security key) —
the ceremony needs real user presence, so it cannot be scripted. Manage passkeys (add / rename /
remove) anytime at **Account → Passkeys** in the dashboard.

The passkey step-up authorizes reads/writes for ~10 minutes and is **separate** from the unlock: the
unwrapped EV key stays cached for the session, but the step-up lapses on its own. When it does, the
vault still shows as unlocked (Re-verify / Lock visible) — the next reveal/edit/create/delete simply
re-prompts your passkey inline (or use **Re-verify** in the toolbar to refresh it ahead of time). No
need to Lock and Unlock again.

A typical web-only onboarding: the new user signs in to the vault origin → **Set up vault
access** (choose a passphrase) → add a passkey → an admin **Grant env access** → the user unlocks and
edits values. (Vault access also requires a role that can write env vars — see
`references/environments.md`.)

**Troubleshooting the web unlock:**

- _"No account key is enrolled for your user yet…"_ → use **Set up vault access** to enroll one (or
  `better-update credentials account create` on the CLI).
- _"Your account key can't open this organization's env vault yet…"_ → ask an admin to **Grant env
  access** on the Vault access page (after a key rotation, run `better-update credentials account
  link`).
- Wrong-passphrase errors come from your account passphrase. If it was set on the CLI it equals this
  device's identity passphrase; if set in the browser it is the passphrase you chose at enrollment.
  Re-seal with `better-update credentials account reseal` if a CLI passphrase change drifted.

Env-var **values** are still managed day-to-day with `better-update env …` (see
`references/environments.md`); the split only changes _where_ those values are encrypted and whether
the **browser** can edit them. New orgs are born forked, so no cutover is needed; **CLIs that predate
the env-vault split cannot bootstrap a new org** (they can't produce the env wraps) — upgrade first.
