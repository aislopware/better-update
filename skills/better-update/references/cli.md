# CLI reference (complete)

Authoritative reference for the `better-update` CLI, mirroring `apps/cli/src/commands`. Install the standalone binary (no Node/Bun at run time; the npm package is deprecated and gets no new versions):

```bash
curl -fsSL https://raw.githubusercontent.com/aislopware/better-update/main/install.sh | sh
# Windows (PowerShell)
powershell -ExecutionPolicy ByPass -c "irm https://raw.githubusercontent.com/aislopware/better-update/main/install.ps1 | iex"
```

Conventions below: `<x>` = required positional, `[x]` = optional, `--flag` defaults noted inline.
Every boolean flag is negatable — `--no-foo` turns `foo` off (useful for the ones that default on); `--yes` has the alias `-y`. Numeric flags (`--limit`, `--page`, …) are validated by the parser (a bad value is a usage error, exit 2; negatives need `--limit=-1`). `--completions <shell>` / `--log-level` are built-in global flags on every command (there is no `--wizard`: it would prompt before the CI / `--json` gates).

Global `--json` keeps stdout machine-clean end to end: help and usage rendering go to stderr and a usage error (unknown flag, missing required flag/arg, bad value) is itself an error envelope `{ ok: false, error: { code: 2, tag: "UsageError" } }` on stdout. Repeating a single-valued flag is a usage error (exit 2), and `--json` / `--no-json` count as the same flag, so pass at most one of them; on such a repeat the first one only picks whether the error comes as an envelope or as text. A command prints exactly one JSON document; the output of the tools it runs (expo, xcodebuild, adb, bundletool, …) and warnings go to stderr, and a crash still ends in an error envelope. `env exec` is the exception: its stdout is the output of the command it runs. An error envelope may also carry a top-level `data` with what the command did before it failed (for example the already-live updates of a partial `update publish`, or an upload whose TestFlight configuration failed): read it before you retry.

## Table of contents

- [Configuration & auth](#configuration--auth)
- [Top-level: login · logout · whoami · init · status · doctor · open · autocomplete](#top-level-misc)
- [projects](#projects) · [branches](#branches)
- [update](#update) · [channels](#channels)
- [build](#build) · [builds](#builds)
- [credentials](#credentials) (signing + E2E vault)
- [env](#env) · [environments](#environments)
- [fingerprint](#fingerprint) · [analytics](#analytics) · [audit-logs](#audit-logs)
- [apple](#apple) · [macos](#macos) · [submit](#submit) · [testflight](#testflight) · [app-store](#app-store)
- [devices](#devices) · [webhooks](#webhooks)
- [Exit codes](#exit-codes)

## Top-level command tree

```
better-update
├── login / logout / whoami        Auth + identity
├── org                            list · switch — this session's active organization
├── init / status / doctor / open  Project link, status, diagnostics, dashboard
├── autocomplete <shell>           Print a shell completion script
├── projects                       list · create · get · rename · archive · unarchive · delete
├── branches                       list · view · create · rename · delete
├── update                         publish · list · view · edit · delete · promote · republish ·
│                                  rollback · roll-back-to-embedded · revert · revert-rollout ·
│                                  rollout (set/complete/revert) · configure · insights ·
│                                  embedded:upload · embedded:list · embedded:view · embedded:delete
├── channels                       list · view · create · update · pause · resume · delete ·
│                                  insights · rollout (create/update/complete/revert)
├── build [+ configure]            Local native build; configure scaffolds eas.json profiles
├── builds                         list · get · download · download-symbols · run · delete ·
│                                  install-link · compatibility-matrix · upload · resign
├── credentials                    Signing vault + E2E encryption (see its section)
├── env                            list · get · set · update · delete · history · rollback ·
│                                  import · export · pull · push · exec
├── environments                   list · create · rename · delete (org environment definitions)
├── fingerprint                    generate · compare
├── analytics                      adoption · updates · downloads · channels · platforms
├── audit-logs                     list
├── apple                          login · logout · whoami (Apple Developer session)
├── macos                          sign · package · notarize · release — Developer ID signing, DMG/zip/pkg, notary, update feeds
├── submit                         Submit a build to App Store Connect / Google Play
├── testflight                     group (list/create/delete) — TestFlight beta groups
├── app-store                      version (list/create/set/localize) · submit · status ·
│                                  release · rollout (start/status/pause/resume/complete)
├── devices                        add · list · view · sync · rename · enable · disable · delete
└── webhooks                       list · create · view · update · delete (stored only, not delivered yet)
```

## Configuration & auth

Server URL resolution (priority order):

1. `BETTER_UPDATE_URL` env var (API base URL).
2. `BETTER_UPDATE_WEB_URL` env var (web URL — for `login` callback).
3. `~/.better-update/config.json` fields `baseUrl` and `webUrl`.
4. Defaults: baked in at CLI build time (API + web).

Auth token: `BETTER_UPDATE_ROBOT` env var — a robot account's bundled credential, used for both API
auth (bearer half) and credential-vault decrypt (identity half) automatically wherever each is
needed — see `credentials robot create`. Falls back to `~/.better-update/auth.json` (created by
`login`).
Project id per project: `expo.extra.betterUpdate.projectId` in the Expo config (Expo) or top-level
`projectId` in `eas.json` (non-Expo) — written by `init`. Every Expo config form is read —
`app.json`, `app.config.json`, `app.config.js` and `app.config.ts` (evaluated by the binary itself,
no project-side TypeScript needed) — and dynamic configs see the resolved env vars via
`process.env`.

Minimum-version killswitch: at startup the CLI reads the server's `/api/config` `requireCliVersionAbove`
(Worker var `REQUIRE_CLI_VERSION_ABOVE`) and hard-blocks (exits non-zero) unless its version is **strictly
newer** than that value — letting the server retire a release with a critical bug. To force an upgrade, set
the var to the version you want to retire (that version and older are blocked); `0.0.0` (default) blocks
nothing. There is no opt-out, and a `HOME` that cannot be written does not lift the block. The result is cached ~15 min in `~/.better-update/min-cli-version.json`, for
the server URL it came from (after a change of `BETTER_UPDATE_URL` the new server is asked), and fails open
(allows) when the server is unreachable and nothing is cached, so an outage never bricks a current CLI.

## Top-level misc

```bash
better-update login [--api-key]          # browser sign-in; --api-key pastes the token of another CLI login
better-update logout [--all]             # end this login on the server + remove the token; --all also clears the cached Apple sessions
better-update whoami                     # show the authenticated user/actor + active organization
better-update org [list]                 # organizations you belong to (● marks this session's active one)
better-update org switch [<slug-or-id>]  # set the session's active org (prompts when omitted)
better-update init [--id <id>] [--name <name>] [--slug <slug>]
better-update status                     # linked project info, credential counts, recent build counts
better-update doctor                     # diagnostics (Node>=22, signing tools, server, auth, config); exit 6 on any fail
better-update open [resource]            # open the dashboard (resource: project|builds|updates|channels|branches|credentials|devices|env-vars|settings; default project)
better-update autocomplete <shell>       # shell ∈ bash|zsh|fish|powershell
```

- `login` writes `~/.better-update/auth.json` (mode `0600`). It creates a login of its own, separate
  from the browser's, and needs a browser sign-in from the last 24 hours (an older one is asked to sign
  in again). `--api-key` is for a machine without a browser: it accepts only the token of another CLI
  login (from `auth.json` there), checks it with the server and does not save a refused one. A browser
  session token does not work. Both need a TTY: under `--json` / `--non-interactive` /
  CI the command exits 2 (`InteractiveProhibitedError`) instead of opening a browser. CI doesn't use this at all — it authenticates via the
  `BETTER_UPDATE_ROBOT` env var (see `credentials robot create` below), never `login`. Never copy a
  person's `auth.json` into CI.
- "This login is no longer accepted" (exit 3) means the token predates the server's separate CLI
  logins, expired, or was ended: run `better-update login` once. A refused robot token also exits 3,
  without a login prompt.
- `logout` ends the stored login on the server too, so a copy of the token stops working, also while
  `BETTER_UPDATE_ROBOT` is set. If the server cannot be reached it says so and still removes the token
  (exit 0); with `--json`, `serverSessionEnded: false` means that a copy of the token still works until
  it expires.
- The CLI login is pinned to ONE active organization — the one the browser had active at `login` time —
  and sticky afterwards (switching orgs or signing out in the web dashboard does NOT touch it). Every command (projects, robots, env vars, vaults) scopes to it; an
  unexpectedly empty `list` usually means the wrong active org. `org switch` also drops the cached
  credential/env vault keys, since they belong to the previous org's vaults.
- `init` links the local project (Expo **or** any build system) to the project with its slug, archived
  ones included, and creates one when there is none. With `--id` it links by explicit project id
  (skips slug lookup/creation). For non-Expo projects, `--name`/`--slug` default to package.json name /
  kebab-cased name, and the id is written to `eas.json`, not `app.json`. A `projectId` already in an
  Expo project's `eas.json` is updated too, because it wins over the Expo config.
  - A broken Expo config or `eas.json` stops it before anything is created.
  - When the directory is linked to a project it cannot find (deleted, or in another organization than
    the active one), it asks before it replaces the link; without prompts it exits 4. Check
    `better-update org list` first.
  - A dynamic-only Expo config (`app.config.js`/`.ts`, no `app.json`) cannot be written to: `init`
    prints the exact `extra: { betterUpdate: { projectId } }` snippet to paste in by hand. It fails
    unless `eas.json` holds the link.
  - It also fails with that snippet, and changes nothing in the file, when `app.json` has comments, JSON5 syntax
    or a number too large to be read exactly. An `eas.json` like that is refused too.
- `open devices` is an organization page. `project`, `credentials`, `env-vars` and `settings` open the
  organization's page outside a linked project. An unknown resource exits 2.

## projects

```bash
better-update projects list [--query <q>] [--sort <lastActivityAt|name>] [--archived] [--all] [--limit <n>=50] [--page <n>=1]
better-update projects create --name <name> --slug <slug>
better-update projects get <id>
better-update projects rename <id> --name <new-name>
better-update projects archive <id> [--yes]
better-update projects unarchive <id>
better-update projects delete <id> [--yes]
```

`list`: `--limit` max 100; `--sort` defaults to `lastActivityAt`. By default lists only active
projects; `--archived` lists only archived ones, `--all` lists both. The `Status` column shows
`active`/`archived`.

`archive`: hides the project and makes it **read-only** — publishes, builds, env changes, renames,
and other writes are rejected with 403 until you `unarchive`. OTA updates already on devices keep
serving. Reversible. `archive`/`delete` prompt for confirmation; pass `--yes` to skip (required in
non-interactive/CI). `unarchive` restores the project to active, writable state.

`delete` also ends the project's robots. When one of them held vault access, credential downloads (and
env reads) stop for the whole organization until an org admin rotates that vault: the confirmation says
so, and `--json` returns `rotationPending: true` with the `commands` to run.

## branches

```bash
better-update branches list
better-update branches view <target>          # target = branch ID OR name (prints id, name, project, update count)
better-update branches create --name <name>
better-update branches rename <id> --name <new-name>
better-update branches delete <id>
```

## update

### update publish

```bash
better-update update publish [flags]
```

| Flag                                                                     | Default      | Notes                                                                                                                                                                                             |
| ------------------------------------------------------------------------ | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--branch <name>`                                                        | —            | Target branch.                                                                                                                                                                                    |
| `--channel <name>`                                                       | —            | Route via a channel name (resolves to its branch) instead of `--branch`. A channel that doesn't exist yet is auto-created on first publish, linked to a new branch of the same name (EAS parity). |
| `--platform <ios\|android\|all>`                                         | `all`        | Restrict to one platform.                                                                                                                                                                         |
| `--message <text>`                                                       | —            | Free-form description.                                                                                                                                                                            |
| `--environment <name>`                                                   | `production` | Env-var environment to inject during export (default comes from `--profile` when given, resolved like EAS when it sets none).                                                                     |
| `--profile <name>`                                                       | —            | eas.json build profile: its `environment` picks the env scope and its `env` block overlays the server vars (profile wins) — same merge as `build`.                                                |
| `--auto`                                                                 | off          | Skip prompts (CI mode).                                                                                                                                                                           |
| `--clear`                                                                | off          | Drop existing assets before upload.                                                                                                                                                               |
| `--rollout-percentage <1-100>`                                           | —            | Initial rollout percentage. Omit for 100%.                                                                                                                                                        |
| `--input-dir <path>`                                                     | —            | Use a pre-bundled `expo export` dir (with `--skip-bundler`).                                                                                                                                      |
| `--skip-bundler`                                                         | off          | Skip running `expo export`; requires `--input-dir`.                                                                                                                                               |
| `--emit-metadata`                                                        | off          | Write `eas-update-metadata.json` after publish, into `--input-dir`, else `dist/`. `--json` names it in `metadataFile` (`null` when it could not be written).                                      |
| `--no-bytecode`                                                          | off          | Disable Hermes bytecode, emit raw JS.                                                                                                                                                             |
| `--source-maps`                                                          | **on**       | Emit JS source maps and store the launch bundle map with the update for crash symbolication (`--no-source-maps` to skip; auto-skipped on Expo CLIs without the flag).                             |
| `--private-key-path <path>`                                              | —            | RSA PEM to code-sign the rendered manifest (reads cert from app.json).                                                                                                                            |
| `--allow-dirty`                                                          | off          | Proceed with uncommitted changes, or when git cannot tell.                                                                                                                                        |
| `--patch-base-window <n>`                                                | `10`         | Max recent updates to bsdiff against (0 = embedded baseline only).                                                                                                                                |
| `--no-patches`                                                           | off          | Skip bsdiff patch generation (the `patches` step is on by default).                                                                                                                               |
| `--manifest-body-file` / `--signature-file` / `--certificate-chain-file` | —            | Pre-built signed payload; `*-ios` / `*-android` variants for per-platform.                                                                                                                        |

Calls `expo export` internally unless `--skip-bundler` — you do NOT need to export first.

With the `fingerprint` runtime policy, `publish` warns (`warnings` in `--json`) when no recorded build of
that platform has the update's runtime version: installed apps would not receive it. Expect the warning
once after upgrading from a CLI that computed the hash without the environment variables.

Platforms publish one after another, and each update is live as soon as it is created. If a later
platform fails (iOS published, then Android's export fails), the command fails with the ORIGINAL
error's tag and exit code (e.g. `BuildFailedError`, exit 6; a crash exits 1 as `Unknown`), lists the
updates that are already live after the message, and the `--json` error envelope carries them in `data`:
`{ ok: false, error: { code: 6, tag: "BuildFailedError", … }, data: { published: [{ platform, updateId, groupId }], failedPlatform } }`.
Re-run with `--platform <failedPlatform>` to publish the rest (it becomes a new group), or revert
the live update(s). Once anything is live the CLI never auto-logs-in and retries (that would publish
the live platform again); an expired session on the first platform still triggers the login retry.
A platform counts as live once its update row is created, so a failure in its later phases
(sourcemap upload, patch precompute) also lists it, even on the first platform. On Ctrl-C after a
platform is live, the live updates are printed to stderr before the command exits. On Ctrl-C while an
update is being created, stderr says that this one may already be live: check with `update list`.

### Other update subcommands

```bash
better-update update list [--branch <name>] [--platform <ios|android>] [--limit <n>=20] [--offset <page>]   # --limit at most 100
better-update update view <id>                               # single update: branch, platform, runtime, rollout %, rollback?, message
better-update update edit [groupId] [--branch <name>] [--rollout-percentage <1-100>]   # set rollout % for a whole group (interactive picker if no id); see "Rollout edits" below
better-update update sourcemap <id> [--output <path>]        # download the JS sourcemap stored at publish time (default ./<id>.map)
better-update update delete <groupId>
better-update update promote <updateId> --channel <name> [--private-key-path <pem>] \
                              [--manifest-body-file …] [--signature-file …] [--certificate-chain-file …]   # signed updates: see below
better-update update republish (--group <id> | --update <id> | --branch <name> | --channel <name>) \
                               (--to-branch <id> | --to-channel <name>) \
                               [--platform <ios|android>] [--message <text>] [--rollout-percentage <1-100>] [--project-id <id>]
better-update update rollback --branch <name> [--platform <ios|android|all>=all] [--runtime-version <v>] [--message <text>] \
                              [--environment <name>=production] [--commit-time <ISO>] \
                              [--directive-body-file …] [--signature-file …] [--certificate-chain-file …] [--private-key-path <path>]
better-update update roll-back-to-embedded …                 # EAS-parity alias of `update rollback` (same flags)
better-update update revert [--branch <name>] [--platform <ios|android|all>=all] [--type <published|embedded>] [--runtime-version <v>] [--message <text>] [--environment <name>=production]
better-update update revert --group <groupId> [--platform …] [--message …]   # non-interactive; each update must be the LATEST for its platform+runtime (EAS update:rollback parity); no --branch/--type/--runtime-version
better-update update revert-rollout <groupId>                # revert the in-progress rollout for EVERY update in a group
better-update update rollout set <updateId> <percentage>     # percentage 1–100, positional
better-update update rollout complete <updateId>             # → 100%
better-update update rollout revert <updateId>               # → 0% (single update)
better-update update configure [--runtime-policy <p>] [--check-automatically <v>] [--fallback-timeout <ms>] \
                               [--no-enable-bsdiff] [--disable-anti-bricking-measures] [--use-embedded-update] [--no-enabled] \
                               [--request-header KEY=VALUE …] [--force]   # write expo-updates config into the Expo config; --force keeps a pinned runtimeVersion unless --runtime-policy is passed
better-update update embedded:upload --platform <ios|android> --bundle <path> --embedded-id <uuid> \
                               [--branch <name>] [--channel <name>] [--runtime-version <v>] [--message <text>] [--environment <name>] [--profile <name>] [--auto]
                               # pass the --profile the native build used: --environment defaults to its environment, else
                               # production, and other variables can give another runtime version than the binary's
                               # warns when the installed expo-updates cannot patch against it (see publishing.md)
better-update update embedded:list [--branch <name>] [--platform <ios|android>] [--runtime-version <v>] [--limit <n>=20]   # --limit at most 100
better-update update embedded:view <embeddedId>              # details for one registered baseline
better-update update embedded:delete <embeddedId>            # unregister a baseline (its bsdiff patches are deleted too)
better-update update insights <groupId> [--period <1d|7d|30d|90d>]   # traffic/adoption per update in a group
```

`--commit-time` is rarely needed: without it the server dates an unsigned rollback itself, just after
the live update. A time you do set must be newer than the live update and at most 24 hours ahead. The
CLI rewrites it to the form the device needs; inside a `--directive-body-file` it must already be
canonical ISO 8601 with milliseconds and a trailing `Z` (`2026-05-06T14:00:00.000Z`).

**Rollout edits.** The rollout of an update can only change while it is what devices receive. When a
newer update above 0% exists, `edit`, `rollout set|complete|revert` and `revert-rollout` answer 409:
revert the newer one first, pause the channel, or use `update rollback`. After the newer one is at 0%,
the update before it can go to 0% or 100%, but 1–99% works only on the newest update. The two group
commands (`edit`, `revert-rollout`) try every update of the group, print one line per platform, and exit
non-zero when one was refused (`--json` error `data`: `{ groupId, changed, refused }`).

**Signed updates.** The id inside a signed manifest is the update's id, so the same signed manifest
cannot be used twice. Promoting or republishing a signed update without a replacement manifest is refused
with 400; passing the signed manifest that is already in use is refused with 409. Pass
`--private-key-path <pem>` to `update promote` to sign its manifest again with a new id and time
(certificate from the app config; not combinable with the `--*-file` options), or point the channel at
the branch. Signing again needs a server at least as new as this option; an older one is refused up front.
Pointing the channel at the branch (`channels update`) needs no new signature and works with any server.

`update republish --rollout-percentage <n>` starts the copies at that percentage, so they never reach
everyone first. It also needs an upgraded server and is refused otherwise. With `--branch` / `--channel`,
`republish` refuses when the newest update, or one platform of its group, was pulled to 0%.

> Three different "revert" verbs: **`update rollout revert <updateId>`** drops one update to 0%;
> **`update revert-rollout <groupId>`** does that for a whole group; **`update revert`** undoes the
> latest _update_ on a branch (republish previous, or rollback-to-embedded).

`update revert` works per platform and runtime version, never across them:

- `--branch` reverts the newest group on the branch, each platform on its OWN runtime: it republishes
  the update before it on that same (platform, runtime) track. When the branch carries several
  runtimes (app 5.1.8 and 5.1.9), the app config (resolved like `update publish`, with
  `--environment`'s env vars) must agree with the newest group's runtime; if it differs or cannot be
  read, the command refuses (exit 2) and asks for `--runtime-version`. A single-runtime branch never
  reads the config.
- `--type embedded` picks the newest group exactly like `published` and publishes one
  rollback-to-embedded directive per platform, on the runtime of the update being reverted, never
  the runtime the local app config resolves (an unset `APP_VERSION` or a bumped `package.json` would
  otherwise roll back the wrong runtime). Existing rollback directives are skipped when picking that
  update. A branch with no update to revert is refused. If it stops part way, it prints the
  `update rollback --platform … --runtime-version …` command that finishes the rest.
- `--runtime-version <v>` reverts the newest group that has an update on `<v>`, and only its updates
  on `<v>`: under `nativeVersion` (`5.1.9(12)` on iOS, `5.1.9(34)` on Android) it reverts one platform.
- `update rollback` / `roll-back-to-embedded` target the runtime the app config resolves per
  platform, or `--runtime-version <v>` (one value across platforms that resolve different runtimes
  is refused: add `--platform`). The human output and `--json` (`results[].runtimeVersion`) name the
  runtime. When the branch has no update on a target runtime (a rollback directive there does not
  count) it warns, naming the runtimes it does serve (`--json`: `warnings`); on a terminal it asks
  before publishing. If the check itself fails it warns and publishes anyway.
- The previous updates are republished as their whole group when they are exactly that group;
  otherwise one by one (each becomes its own group), so no platform outside the revert is touched.
- When the update before is a rollback directive (the server never republishes one), that platform
  gets a fresh rollback-to-embedded directive on its runtime instead.
- Refused before anything is published (exit 2): an update being reverted is mid-rollout
  (0 < % < 100; end it with `update rollout revert` / `update rollout complete` first), or the update
  before is code-signed or carries a precomputed manifest (`revert` cannot re-sign: re-publish that
  commit with `update publish --private-key-path`, or `update promote <id> --channel …` with the
  signed-manifest files; a signed directive → `update rollback --private-key-path`).
- When it takes several calls and one fails after another went live, it fails with the original
  error's tag and exit code, lists what went live (`--json`: `data: { published, remainingPlatforms }`)
  and prints the `update revert --group <reverted group> --platform <p>` to finish. Do NOT re-run the
  same revert: the live update is now the newest, so a re-run would revert it and bring the bad
  update back. Ctrl-C after something went live prints the same list.
- `--group` requires each of the group's updates (∩ `--platform`) to be the newest on its own
  (platform, runtime) track. When none has an earlier update, it publishes rollback-to-embedded
  directives for exactly the group's platforms and runtimes. When only some do, it refuses: revert
  them one at a time with `--platform`.

## channels

```bash
better-update channels list
better-update channels view <target>                         # target = channel ID OR name
better-update channels create --name <name> --branch <branch-name>
better-update channels update <id> --branch <new-branch-name>     # relink (NO `channels point`)
better-update channels pause <id>
better-update channels resume <id>
better-update channels delete <id>
better-update channels insights <name> [--period <1d|7d|30d|90d>]   # adoption/traffic for a channel
```

A new channel name must not start or end with whitespace or contain control characters: no device could
ask for it. The same goes for `update publish --branch <name>` when it would create the channel.

### channels rollout (branch-level traffic split)

```bash
better-update channels rollout create <channelId> --branch <new-branch> --percentage <1-100> [--runtime-version <rtv>]
better-update channels rollout update <channelId> --percentage <1-100>
better-update channels rollout complete <channelId>
better-update channels rollout revert <channelId>
```

`--runtime-version` constrains the rollout to a single runtime version.

## build

```bash
better-update build [--platform <ios|android|macos|windows|linux|all>] [flags]
better-update build configure [--force]      # scaffold/top-up eas.json default profiles (--force overwrites)
```

`--platform` is **optional** — auto-detected from `app.json` when omitted. `--platform all` builds
ios and android **in parallel** (output lines are tagged `[ios]` / `[android]`); not combinable with
`--json` or `--output`. `--platform macos` (never auto-detected, never part of `all`) builds a
Developer ID app from the profile's `macos` section — see `references/native-builds.md#macos-developer-id-builds-signing--notarization`.
`--platform windows|linux` (never auto-detected) runs the profile's `custom.<platform>` command and
uploads every installer / package its `artifactPath` glob matches, one build each — see
`references/native-builds.md#windows--linux-builds-and-update-feeds`.

| Flag                                                    | Default      | Notes                                                                                                                              |
| ------------------------------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `--platform <ios\|android\|macos\|windows\|linux\|all>` | auto         | Auto-detected when omitted; `all` = ios + android in parallel; `macos` = Developer ID build; `windows` / `linux` = custom command. |
| `--profile <name>`                                      | `production` | Build profile (matches `eas.json` profile names).                                                                                  |
| `--message <text>`                                      | —            | Free-form description on the build record.                                                                                         |
| `--no-upload`                                           | off          | Upload is on by default; `--no-upload` for a dry run.                                                                              |
| `--output <path>`                                       | —            | Copy the built artifact to this path.                                                                                              |
| `--raw-output`                                          | off          | Raw Gradle/Xcode output instead of the formatted spinner.                                                                          |
| `--clear-cache`                                         | off          | Build without cached state: clears Metro's cache and skips Gradle's build cache for this run.                                      |
| `--no-doctor`                                           | off          | Skip the warning-only `expo-doctor` check (Expo builds). Same as `BETTER_UPDATE_BUILD_DISABLE_EXPO_DOCTOR_STEP=1`.                 |
| `--freeze-credentials`                                  | off          | Fail fast if credentials are missing instead of prompting (CI). A stale profile still regenerates headless given a team ASC key.   |
| `--allow-dirty`                                         | off          | Proceed even with uncommitted changes, or when git cannot tell.                                                                    |
| `--auto-submit`, `-s`                                   | off          | After upload, submit using the eas.json submit profile of the same name. See below.                                                |
| `--auto-submit-with-profile <name>`                     | —            | After upload, submit using a specific submit profile.                                                                              |
| `--what-to-test <text>`                                 | —            | iOS-only TestFlight changelog when auto-submitting.                                                                                |

`--auto-submit` checks the submit profile before the build starts: Google Play needs a profile that builds
an `.aab`, and an invalid `releaseStatus` or `rollout` fails there. For iOS, when the submit profile has
`ios.bundleIdentifier` and upload credentials, the build profile must make an `app-store` device build and
`--what-to-test` must be valid. With `--json` the build's one document has an `autoSubmit` key:
`{ status: "submitted", submission }`, or `{ status: "skipped", reason }` when nothing was uploaded to a
store (no upload credentials configured, for example). A skipped submit warns and still exits 0, because
the build is stored. A failed one exits non-zero and carries the build's result in the error envelope's
`data`, with the `submit --id <buildId>` command that finishes.

A login that is refused after the native build ends the command with exit 3, and it does not log in and build
again. The error names the `builds upload` command when `--output` kept a copy that can be uploaded. Without
`--output`, build again. When a later Windows / Linux installer fails to upload, the error (and `--json`
`data`) lists the builds already stored and the files still missing.

## builds

```bash
better-update builds list [--platform <ios|android|macos>] [--profile <name>] [--runtime-version <v>] \
                          [--distribution <app-store|ad-hoc|development|enterprise|simulator|play-store|direct|developer-id>] \
                          [--sort <createdAt|platform|distribution|runtimeVersion|appVersion>] [--limit <n>=10]   # --limit at most 100
better-update builds get <id>                                 # macOS builds add notarization, min macOS, archs, team
better-update builds download <id> [--output <path>] [--apk]  # download artifact (.ipa/.apk/.aab); --apk = universal APK of an .aab build
better-update builds download-symbols <id> [--type <dsym|js-sourcemap|proguard-mapping|native-symbols>] \
                                      [--output <dir>]        # download stored debug symbols for crash symbolication
better-update builds run [<id>] [--latest] [--platform <ios|android|macos>] [--simulator <name|udid>] \
                         [--device-id <udid>] [--device] [--emulator <serial>] [--package <name>]   # install + launch on a sim/emulator/device, or open a macOS build on this Mac
better-update builds delete <id>
better-update builds install-link <id>                        # --json: artifactUrl, installUrl (iOS itms-services / Android APK / null), expires (number)
better-update builds compatibility-matrix                     # runtime-version coverage per channel; flags gaps
better-update builds upload <artifact-path> --platform <ios|android> [--profile <name>=production] [--message <text>]
better-update builds upload <file>… --platform <windows|linux> [--profile <name>]   # .exe/.msi or .AppImage/.deb/.rpm, one build each
better-update builds resign --build <id> [--profile-id <id>] [--cert-id <id>]   # print the steps to re-sign an iOS build (iOS only)
```

- `builds list --sort` accepts a `-` prefix for descending (e.g. `-createdAt`).
- `builds run`: `--device-id` implies `--device`; `--simulator` boots a simulator that is not running. A
  build id needs no linked project, `--latest` does.
- `builds install-link --json` still carries the old label keys (`Artifact URL`, `Install URL`,
  `Expires`). They go away in the next minor release: read the camelCase ones.
- `builds resign`: `--cert-id` only names the certificate's Apple team in the instructions. `--json`
  returns `buildId`, `artifactUrl`, `profilePath` and `appleTeamIdentifier`.

## credentials

Bare `better-update credentials` (or `credentials manager`) launches an interactive
platform→category→action wizard (iOS / Android / macOS). Otherwise:

### Signing material

```bash
better-update credentials list [--platform <ios|android|macos>] [--type <type>]
better-update credentials view <id> --type <type>            # metadata, no secrets
better-update credentials download <id> --type <type> [--output <path>]   # decrypt via vault session → file

better-update credentials upload --platform <ios|android|macos> --type <type> --name <display> --file <path> \
  [--password] [--key-alias] [--key-password] [--key-id] [--issuer-id] [--apple-team-identifier] \
  [--bundle-identifier] [--merchant-identifier] [--pass-type-identifier]
better-update credentials upload-asc-key --p8 <path> [--key-id] [--issuer-id] [--apple-team-identifier] [--name]

better-update credentials delete <id> --platform <ios|android|macos> --type <type>
better-update credentials remove [--platform <ios|android|macos>] [--type <type>] [--yes]   # interactive picker
```

`--type` ∈ `distribution-certificate`, `provisioning-profile`, `push-key`, `push-certificate`,
`apple-pay-certificate`, `pass-type-certificate`, `asc-api-key` (iOS); `macos-certificate` (macOS);
`keystore`, `google-service-account-key` (Android). Type-specific upload flags:

| Type                         | Required extras                               |
| ---------------------------- | --------------------------------------------- |
| `distribution-certificate`   | `--password`, `--apple-team-identifier`       |
| `macos-certificate`          | `--password`                                  |
| `provisioning-profile`       | (none)                                        |
| `push-key`                   | `--key-id`, `--apple-team-identifier`         |
| `asc-api-key`                | `--key-id` (`--issuer-id` team keys only)     |
| `push-certificate`           | `--bundle-identifier`                         |
| `apple-pay-certificate`      | `--merchant-identifier`                       |
| `pass-type-certificate`      | `--pass-type-identifier`                      |
| `keystore`                   | `--password`, `--key-alias`, `--key-password` |
| `google-service-account-key` | (none)                                        |

### Generate / configure / sync

```bash
better-update credentials generate keystore [--name] [--alias] [--store-password] [--key-password] [--common-name] [--organization] [--validity-days <n>=10000]
better-update credentials generate distribution-certificate --asc-key-id <id> [--type <distribution|development|developer-id|mac-app-store|mac-installer|mac-development>=distribution]   # developer-id = macOS Developer ID Application (Account Holder only); mac-* = Mac App Store. Developer ID Installer has no ASC creation path — upload it instead.
better-update credentials generate provisioning-profile --asc-key-id <id> --cert-id <id> --bundle <id> \
  --distribution <APP_STORE|AD_HOC|DEVELOPMENT|ENTERPRISE> [--device-ids id1,id2]
better-update credentials generate push-key [--method <apple-id|upload>] [--key-id] [--apple-team-id] [--p8 <path>] [--asc-key-id] [--name] [--skip-portal-hint]
better-update credentials generate asc-key [--role <ADMIN|APP_MANAGER>=ADMIN] [--name] [--nickname]   # create an ASC API key via Apple ID login (no manual .p8)
better-update credentials generate merchant-id --identifier <merchant.*> [--name] [--bundle-identifier] [--asc-api-key-id <id>] [--profile <name>=production]   # token-first: configured ASC key → headless ASC API; else Apple ID login
better-update credentials generate gsa-key [--file <path>] [--name] [--purpose <fcm|play>] [--skip-portal-hint]

better-update credentials regenerate-profile [--bundle] [--distribution <ad-hoc|app-store|development|enterprise>=ad-hoc] [--all]
better-update credentials configure [--platform <ios|android>] [--bundle] [--android-package] \
  [--distribution <ad-hoc|app-store|development|enterprise>=ad-hoc] [--rebind] [--bind-push-key <id>] [--bind-asc-key <id>] [--bind-fcm-gsa <id>]

better-update credentials sync push [--platform <ios|android|all>=all]                       # local credentials.json → server
better-update credentials sync pull [--platform <ios|android|all>=all] [--profile <name>] [--keys-dir <dir>=credentials] [--skip-gitignore]

better-update credentials revoke distribution-certificate --id <id> [--asc-key-id <id>] [--keep-local]
better-update credentials revoke push-key [--id <local-id>] [--keep-local]
```

For `revoke distribution-certificate`, `id` is a **named flag** (`--id`), not a positional.
`--asc-key-id` defaults to the stored key of the certificate's Apple team; it prompts when there are
several or only keys without a team, and fails when only other teams have keys. `revoke push-key`
without `--id` always asks for confirmation, so CI must pass `--id`, which runs without a prompt.

`regenerate-profile --all` goes on with the next bundle after a failure and then exits non-zero; with `--json`
the error `data` is `{ regenerated, failed }`. Only a refused login stops it early.

`sync pull` writes the credentials configured for **this** project, never "the newest in the
organization". Details and exit codes: `references/credentials.md`.

### E2E encryption vault (identity / access / device / lock)

The credential vault is end-to-end encrypted (age + per-user keypairs); the server only stores
ciphertext. These manage who can decrypt and the local cached-key session.

```bash
better-update credentials identity <create|init|register|show> [--label]   # default `show`; device identity only
better-update credentials robot <create|list|update|rotate|revoke|grant-env> …   # default `list`; org-owned, PROJECT-scoped CI identity
#   robot create [--name] [--no-grant] [--project <projectId>] [--role maintainer|developer|reporter]
#     — mint a robot (bearer + vault identity), grant it (incl. env-vault post-cutover), print BETTER_UPDATE_ROBOT once.
#       One robot = ONE project + ONE role; the project is fixed at creation (no grant/revoke-access
#       subcommands), the name/role can be changed later with `robot update`.
#       --project defaults to the linked project from the local context; --role defaults to developer.
#       MINTING requires Maintainer+ on that project (org admin/owner implicitly); the vault GRANT
#       additionally requires an org admin who is a vault recipient. A plain Maintainer still gets
#       the robot + bundle — the grant degrades to "Registered but not granted" (never sinks the
#       command or the one-time bundle) and an org admin runs `credentials access grant <vault-key-id>`
#       later (printed as "Vault key id"; `userEncryptionKeyId` in the --json of create and list; NOT the robot id).
#   robot list — shows each robot's id, project + role; scoped to the session's ACTIVE ORG, and non-admins
#     only see robots on projects they maintain (empty list ≠ no robots — check `better-update org list`).
#   robot update <id> [--name <name>] [--role maintainer|developer|reporter] — rename and/or change the role in place
#     (the PROJECT is fixed at creation — moving a robot still means mint new + revoke old). A rename also relabels the
#     robot's vault identity; every change lands in the org audit log (`robotAccount.update`, with previous + new values).
#   robot rotate <id> [--identity <AGE-SECRET-KEY-…>] — re-mint the bearer only; pass --identity <key> to get a full
#     bundle back (the flag REQUIRES the robot's current age private key — a bare `--identity` errors before rotating;
#     the key is inside the original BETTER_UPDATE_ROBOT value, which is base64url-encoded JSON)
#   robot revoke <id> [--yes] — bearer stops at once, the server drops its vault access, then each vault it could open is
#     rotated. Until that rotation, credential downloads (and env reads) stop for the whole organization; without --yes the
#     command warns first and, when prompts are allowed, asks. A run without prompts (CI, --json, --non-interactive) revokes.
#     If you are not an org admin it exits 0 with `rotationPending: true` and the `commands` an admin must run
#   robot grant-env <id> — enroll an EXISTING robot into the env vault so it decrypts env vars in CI (post-cutover; idempotent; `create` already covers new robots)
better-update credentials bindings <list|plan|add|remove> …                # default `list`; credential→project bindings (org admin)
#   bindings list [--project <id>] — org credentials bound to the project
#   bindings plan [--apply] — bindings existing project configs rely on (bound/missing); --apply binds every missing one (idempotent)
#   bindings add <resourceType> <resourceId> [--project <id>] — bind (idempotent); appleTeam covers all child credentials + devices
#   bindings remove <resourceType> <resourceId> [--project <id>] — unbind
#     resourceType: appleTeam | ascApiKey | googleServiceAccountKey | androidUploadKeystore; --project defaults to the linked project
better-update credentials passphrase [change]                              # change this device's passphrase; re-seals identity + enrolled account key; default `change`
better-update credentials device <list|link> [<device>] [--yes]            # default `list`; link self-links a new device
better-update credentials access <list|grant|grant-env|rotate|revoke|recover|recovery> …   # default `list`
#   access grant <recipient> [--yes] — BOTH vaults post-cutover (credentials + env) · access rotate [--yes]
#   access revoke <recipient> [--yes] — removes it from every vault it can open and rotates those; no separate rotate needed
#   access grant-env <recipient> [--yes] — env vault only; backfill a recipient granted before `grant` covered both (idempotent)
#   access recover [--key <AGE-SECRET-KEY-…>] · access recovery rotate [--yes]   (both cover both vaults)
better-update credentials unlock [--duration <e.g. 15m|2h|1h30m>]          # cache the vault key (+ env-vault key post-cutover, one prompt) in the OS keychain (default 15m, max 24h)
better-update credentials lock                                             # clear the cached vault keys (credentials + env)
better-update credentials status                                          # is the vault unlocked? remaining TTL
```

With `--json`, `status` returns `{ identity: "device" | "robot", unlocked, remainingMs }` (`null` when
nothing expires), `unlock` adds `cached` and `envVault` (with the reason when the env vault stayed
locked), and `lock` returns `{ locked: true }`.

`identity init` bootstraps the org vault + offline recovery key; `identity create`/`register`
register/re-register this device's own key; `robot create` mints an org-owned CI identity (bearer
secret for API auth + vault identity in one, printed as a single `BETTER_UPDATE_ROBOT` credential);
`access grant`/`revoke` add/remove vault recipients (org members, other devices, or robots) —
post-cutover `grant` (and `device link`) wraps BOTH vault keys, credentials + env. See
`references/credentials.md` for the full model.

### Browser env-vault: account keys (account / env-vault)

Env-var values live in a separate env vault (EV) editable from the web (the instance's vault origin),
leaving signing credentials CLI-only. Orgs are **born forked** at `identity init` — there is no
"migrate" step. The account key + the env-access grant each have a browser path (see
`references/credentials.md`); the CLI commands below are the CLI equivalents.

```bash
better-update credentials account <create|link|reseal|show>   # default `show`; per-USER account key, interactive (no flags)
#   create — enroll your account key (CLI seals it under this device's identity passphrase + self-links it to the EV)
#   link   — (re)grant your existing account key env access after an env-vault rotate
#   reseal — re-seal the escrow under a new passphrase (repair after a passphrase change on another device)

better-update credentials env-vault <rotate|status>          # default `status`; per-ORG (owner/admin)
better-update credentials env-vault rotate                    # re-key EV to current recipients (clears a pending flag after a member removal)
```

To edit env values from the browser you need an account key, a passkey, and an admin grant of env
access — all three have a browser path (**Set up vault access** to self-enroll; an admin clicks
**Grant env access** on the Vault access page). Web errors: _"No account key is enrolled…"_ → **Set up
vault access** (or `account create`); _"…can't open this org's env vault yet"_ → ask an admin to
**Grant env access** (or `account link` after a rotate). CLI error _"This device isn't an env-vault
recipient"_ on `env` commands → the device was granted before `access grant` covered both vaults —
an admin runs `credentials access grant-env <key id or fingerprint>`; for a CI **robot** failing
`env pull`/build-time env export the same way → `credentials robot grant-env <robot-id>`. Note:
**CLIs that predate the env-vault split cannot bootstrap a new org** — upgrade first. Full model +
troubleshooting in `references/credentials.md`.

## env

Project env vars stored server-side (E2E-encrypted), injected into `expo export` at publish time.
Visibility is one of **`plaintext`** or **`sensitive`** — there is no "secret" tier.

```bash
better-update env list [--environments <csv>] [--scope <all|project|global>] [--search <substr>]
better-update env get <key> [--environment <name>=production] [--include-sensitive]   # positional is the KEY; sensitive masked as ****** unless --include-sensitive
better-update env set <KEY=VALUE> [--environment <csv>=production] [--visibility <plaintext|sensitive>=plaintext] [--label <text>] [--description <text>]
better-update env update <key> [--environment <name>=production] [--value <v>] [--visibility <plaintext|sensitive>] [--label <text>] [--description <text>]   # --label/--description = non-secret docs, shared per key, no vault; pass "" to clear
better-update env delete <key> [--environment <name>]          # NO --environment ⇒ deletes the key in EVERY environment
better-update env history <key> [--environment <name>=production]
better-update env rollback <key> --to <revision> [--environment <name>=production]
better-update env import <file> [--environment <csv>=production] [--visibility <plaintext|sensitive>=plaintext]
better-update env push [file=.env.local] [--environment <csv>=production] [--include-profile-keys]   # auto-classify EXPO_PUBLIC_* as plaintext, others sensitive
better-update env export [--environment <name>=production] [--profile <name>]   # prints KEY='value' per line (all values)
better-update env pull [--environment <name>=production] [--profile <name>] [--path <file>=.env.local] [--stdout] [--force]
better-update env exec <environment> [--profile <name>] -- <command…>       # run a command with project env vars injected; exits with its code
```

`env exec` exits like a shell: the command's own code, 128+n when signal n ended it, 127 when the command
is not found and 126 when it cannot be run.

> `env pull` **writes a dotenv file by default** (`.env.local`, `KEY='value'`; the quotes depend on the
> value, so read it with a dotenv parser), prompting before overwrite unless `--force`. To source into a
> shell, use `--stdout`:
> `eval "$(better-update env pull --environment staging --stdout)"`.
> A value no dotenv quote style can hold (it mixes quotes, backslashes or carriage returns, or needs
> quotes and ends in a backslash) fails the file pull with the key's name: use `--stdout` or `env exec`
> for it.
> `--environment` on `set`/`import`/`push` accepts a comma-separated list. More than 300 values (keys x
> environments) go in several requests: if a later one fails, the earlier ones stay saved (`--json` error
> `data`: `{ saved, total }`), and it is safe to run again.
> `--profile <name>` on `export`/`pull`/`exec` (and `update publish`) reads that eas.json build
> profile: its `environment` becomes the default scope and its `env` block overlays the server
> set (profile wins on collision) — the same merge `build` runs, so per-app config can live in
> eas.json instead of the env store.
> `env push` **skips keys any eas.json build profile defines in its `env` block** (printed as
> skipped) so a `pull --profile` → `push` round-trip can't copy eas.json config into the server
> store; `--include-profile-keys` pushes them anyway (e.g. to keep a server-side base value).
> `push --json` lists them in `skippedKeys`. `update --json` returns `{ key, environment, changed }`, with
> `environment` null when only the label or description changed.

## environments

Manages the **organization's** environment definitions (distinct from `env`, which manages a
project's variables). Built-in environments (development/preview/production) can't be deleted.

```bash
better-update environments list
better-update environments create <name>                # lowercase letters, digits, hyphens
better-update environments rename <name> --to <new-name>
better-update environments delete <name>
```

`rename` (like `delete`) is refused while any variable uses the environment, because the name is sealed
inside each encrypted value. To get a new name: create the new environment, set the variables there,
change `--environment` in CI, then delete the old one.

## fingerprint

```bash
better-update fingerprint generate [--platform <ios|android>] [--environment <name>] [--profile <name>]   # combined hash, or per-platform with --platform
better-update fingerprint compare [hash] [--build-id <id[,id]>]… [--update-id <id[,id]>]… [--platform <ios|android>] [--environment <name>] [--profile <name>]
```

`--environment` / `--profile` compute the local hash with the variables `build` and `update publish`
pull. Pass the same ones when the app config reads variables, or the hash differs. `generate --json`
lists each source's type, path or id, reasons and hash, never its contents.

`compare`: the positional `hash` is optional. Resolution — two ids (combined `--build-id` +
`--update-id` ≤ 2) compares both server-side; one id compares that vs the local project; a bare
`hash` compares it vs local. Exit `0` match, `1` mismatch, `2` resolution/usage error.

## analytics

```bash
better-update analytics adoption [--period <1d|7d|30d|90d>]
better-update analytics updates --update-id <id> [--period <1d|7d|30d|90d>]
better-update analytics downloads [--period <1d|7d|30d|90d>]
better-update analytics channels --channel <name> [--period <1d|7d|30d|90d>]
better-update analytics platforms [--period <1d|7d|30d|90d>]
```

`--period` defaults to a server-defined window when omitted.

`downloads` reports what the bundle route actually served — patch vs full bundle, bytes,
and patch hit-rate. That is a different (smaller) number than `updates`: a device already
on the latest update checks in and downloads nothing. The base bundles `update publish`
downloads to compute patches are not counted (CLI 0.91.3+ with server 0.72.2+; older CLIs
added one full download per base on every publish).

All five degrade rather than fail when the server cannot query Analytics Engine: they
still exit `0`, and print `Analytics unavailable …` instead of the empty-table line. With `--json`
these commands, `channels insights` and `update insights` carry `unavailable: true|false`; when it is
`true` the numbers are missing, not zero. `firstSeen` / `lastSeen` are ISO 8601 UTC. On a self-hosted
instance that is usually a missing `CLOUDFLARE_API_TOKEN` worker secret.

## audit-logs

```bash
better-update audit-logs list [--resource-type <type>[,<type>...]] [--from <ISO>] [--to <ISO>] [--limit <n>=100]
```

`--resource-type` accepts a comma-separated list to match several types at once
(e.g. `--resource-type build,update`). `--from` and `--to` take an ISO 8601 date or datetime, in UTC
unless it has an offset (`2026-05-01T07:00:00+07:00`); a date alone is its midnight, so `--to 2026-05-07`
leaves out the 7th. Anything else is refused. `--limit` may be above 100: the CLI reads as many pages as it
needs, and says when older entries exist beyond the limit.

## apple

Manages the Apple Developer **session** (cookie-based, used to issue iOS credentials). Distinct from
the top-level `login`/`logout`/`whoami` (which are for better-update itself). The `builds` and `users`
subgroups are **headless / CI-safe** (stored ASC API key, not the cookie session). **Multiple Apple
accounts** can be cached at once — one OS-keychain entry per Apple ID (macOS Keychain / Windows
Credential Manager / Linux libsecret, same store as the vault-key cache), with the account roster +
active account tracked in `~/.better-update/apple-accounts.json`. Machines without a usable keychain
fall back to `~/.better-update/apple-sessions.json` (0600); legacy single-account storage (keychain
entry or plaintext `apple-session.json`) is auto-migrated on first use.

```bash
better-update apple login [--username <appleId>]    # cached session for that Apple ID restored if present; else 2FA interactive login
better-update apple logout [--all]                  # log out the ACTIVE account (ASC API keys + other cached accounts unaffected); --all clears every account
                                                    # also deletes ~/.app-store/auth/<appleId>/cookie, which signs EAS CLI and similar tools out of that Apple ID
better-update apple whoami                          # show the active Apple ID + team (+ cached-account count)
better-update apple accounts list                   # cached Apple accounts; `*` marks the active one
better-update apple accounts switch [<appleId>]     # switch active account without re-auth; prompts with cached accounts + "log in with a different Apple ID" when omitted

# ASC pre-release builds (CI-safe; shares the ASC resolution below)
better-update apple builds list [--limit 50]                                   # uploaded builds, newest first
better-update apple builds get    (--build <id> | --build-version <n>)         # one build's attributes
better-update apple builds status (--build <id> | --build-version <n>)         # processing + TestFlight beta state
better-update apple builds compliance (--build <id> | --build-version <n>) \   # answer export compliance
  [--no-uses-encryption]                                                       # default: exempt (clears MISSING_EXPORT_COMPLIANCE)
# `get` and `status` show the encryption answer as `unanswered` until compliance is set

# Team / seat administration (needs an ADMIN-role ASC API key)
better-update apple users list
better-update apple users invite --email <e> --first-name <f> --last-name <l> \
  --roles DEVELOPER,APP_MANAGER [--visible-apps <appId,appId>] [--provisioning-allowed | --no-provisioning-allowed]

# IAP sandbox testers — list prefers the public ASC API (CI-safe) when an ASC key resolves
# (--asc-api-key-id > submit profile ascApiKeyId); silently uses Apple ID login when no key is configured
better-update apple sandbox list [--asc-api-key-id <id>] [--profile <name>=production]

# Cookie-only (Apple ID login + 2FA; NOT CI-safe)
better-update apple asc-key list                            # active ASC API keys as seen on Apple (not the local vault)
better-update apple sandbox create --email <e> --password <p> --first-name <f> --last-name <l> \
  [--secret-question <q>] [--secret-answer <a>] [--birth-date YYYY-MM-DD]   # or BETTER_UPDATE_SANDBOX_PASSWORD
better-update apple sandbox delete --id <testerId>
```

- **`apple builds compliance`** is the near-P0 fix for a build stuck in `MISSING_EXPORT_COMPLIANCE`: the bare
  command (or `--no-uses-encryption`) declares the app uses only exempt encryption; `--uses-encryption` declares
  it uses non-exempt encryption. It sets `usesNonExemptEncryption` on the build via `Build.updateAsync`.
- **`apple users invite`** takes comma-separated `--roles` (validated against ASC roles: `ADMIN`, `DEVELOPER`,
  `APP_MANAGER`, `MARKETING`, `FINANCE`, `SALES`, `CUSTOMER_SUPPORT`, `ACCESS_TO_REPORTS`, `READ_ONLY`, …).
  Omitting `--visible-apps` makes all apps visible; supplying App ids scopes the user to them. Apple emails the
  invite. Both `apple users` commands require an Admin-role key (Apple returns 403 otherwise).
- **`apple sandbox list`** is **token-first**: with an ASC API key configured (`--asc-api-key-id` or the submit
  profile's `ascApiKeyId`) it reads the public ASC API (`GET /v2/sandboxTesters`, CI-safe); a token failure
  prints a one-line note and falls back to Apple ID login, and with no key it goes straight to Apple ID (no
  surprise key picker). **`apple asc-key list`** and **`apple sandbox create/delete`** are **cookie-only**
  (Apple's Iris API — the public API has no sandbox-tester create/delete):
  they log in via `apple login` and fail with a clear error under `--non-interactive` / CI. `asc-key list` shows
  what's on Apple (distinct from the local `credentials list` vault); create with `credentials generate asc-key`,
  revoke with `credentials revoke asc-key`. The sandbox password is read from `--password` or
  `BETTER_UPDATE_SANDBOX_PASSWORD` and is never echoed.

## macos

```bash
better-update macos sign <path-to.app|binary> [--certificate-id <id>] [--entitlements <plist>] \
  [--identifier <id>] [--notarize] [--notarize-timeout <dur>] [--asc-key-id <id>] [--apple-id <email> --team-id <TEAMID>]
better-update macos package <path-to.app> [--format <dmg|zip|pkg|tar.gz>=dmg] [--output <path>] [--notarize=true] \
  [--certificate-id <id>] [--installer-certificate-id <id>] [--timeout <dur>] \
  [--asc-key-id <id>] [--apple-id <email> --team-id <TEAMID>]
better-update macos notarize <path-to .app|.dmg|.pkg|.zip> [--asc-key-id <id>] \
  [--apple-id <email> --team-id <TEAMID>] [--wait=true] [--staple=true] [--timeout <dur>] [--submission-id <id>]
better-update macos release create [<buildId>…] [--channel <name>=latest] [--notes <text> | --notes-file <path>] \
  [--critical] [--rollout <1-100>] [--phased-rollout-hours <1-720>] [--sparkle-key-file <path>] \
  [--maximum-deltas <0-10>=3] [--tauri-key-file <path>] [--environment <env>] [--file <path>]
better-update macos release list [--channel <name>] [--limit <n>=20]   # --limit at most 100
better-update macos release rollout <releaseId> [--percentage <1-100>] [--phased-rollout-hours <0-720>]
better-update macos release halt|resume|delete <releaseId>
better-update macos release critical <releaseId> [--off]
```

Signs, packages and notarizes macOS apps distributed **outside** the Mac App Store, using the vault
(`build --platform macos` runs the same steps after building — see `references/native-builds.md`):

- **`macos sign`** downloads + decrypts the stored **Developer ID Application** `.p12` (create one
  with `credentials generate distribution-certificate --type developer-id`, or upload an exported
  one with `credentials upload --platform macos --type macos-certificate`), imports it into an
  ephemeral keychain (no auto-lock, Apple's intermediates included, torn down on every exit path),
  then signs **inside-out** — never `--deep`: every nested framework / helper app / XPC service /
  dylib / loose Mach-O (including sidecar executables beside the main one in `Contents/MacOS`)
  first, the outer bundle last, always with the hardened runtime + a secure timestamp. Each item
  keeps its own entitlements minus `com.apple.security.get-task-allow`; ad-hoc/linker-signed loose
  code gets a real identifier (`<bundleId>.<name>`). `--entitlements` replaces the outer bundle's
  only. Ends with `codesign --verify --deep --strict` and a Developer ID audit. Cert resolution:
  `--certificate-id` › lone stored Developer ID cert (printed) › interactive picker. A bare Mach-O
  binary (CLI tool) signs directly; give it `--identifier <id>` and keep that fixed across releases
  — with the team it is the designated requirement the Keychain and TCC know the program by, so
  "Always Allow" survives updates (otherwise it keeps the linker's `a.out`). A Bun-compiled binary
  needs `com.apple.security.cs.allow-jit` (else JIT is off, ~2x slower) and
  `com.apple.security.cs.disable-library-validation` (else embedded `.node` addons fail to load).
  Notarize a bare binary as a zip (`ditto -c -k --keepParent bin bin.zip`); it cannot be stapled,
  Gatekeeper looks the ticket up online. `--notarize` chains into the notarize flow below (an `.app`
  or a `.dmg`).
- **`macos package`** audits the app first (refuses one that is not Developer ID-ready), then
  builds the container: **dmg** (HFS+ UDZO with an Applications link, signed with the Application
  identity as `<bundleId>.dmg`), **zip** (notarizes + staples the `.app`, then `ditto` zips it —
  a zip cannot carry a ticket), **tar.gz** (the same, archived as the `.app.tar.gz` the Tauri
  updater installs), or **pkg** (`productbuild` signed with a stored **Developer ID
  Installer** certificate; upload-only — ASC cannot create one). Only the outermost container is
  notarized and stapled. `--certificate-id` applies to the dmg format only.
- **`macos notarize`** submits via `xcrun notarytool` and prints the submission id at once. An
  `.app` is zipped automatically; `.dmg`/`.pkg`/`.zip` upload as-is. Auth mirrors `submit` (key
  over password): `--asc-key-id` › `--apple-id` + `--team-id` with the app-specific password from
  `EXPO_APPLE_APP_SPECIFIC_PASSWORD` › the team-labeled ASC-key picker (non-interactive runs fail
  with guidance). `--timeout` bounds the wait (a new certificate's first submissions can take
  hours); a timed-out submission is not a failure — rerun with `--submission-id <id>` to keep
  waiting and staple. On **Accepted** it staples (`stapler staple` + `validate`; skipped for `.zip`).
  On **Invalid** it prints Apple's issues grouped per file. `--wait=false` returns after upload.
  Exit codes: 2 validation, 5 missing vault credentials, 6 codesign/keychain/notarization failure.
- **`macos release`** publishes finished Developer ID builds to the project's public update feeds
  (Sparkle `appcast.xml`, electron-updater `<channel>-mac.yml`, Tauri `<channel>-tauri.json`).
  `create` takes build ids, or releases the builds of the newest version not yet on the channel; of
  builds rebuilt for the same format and architecture only the newest
  (`--json` prints the release, or a list when several were released). It downloads each stored
  artifact (or hashes `--file` after checking it is the same bytes), computes the sha512 and the
  Sparkle EdDSA signature (and, for a `tar.gz` build, the Tauri minisign signature; for a `zip`, the
  electron-updater blockmap for differential downloads) locally, and
  refuses a release the app would reject (unsigned or wrong key versus the recorded `SUPublicEDKey`
  / Tauri updater `pubkey`). `--phased-rollout-hours` adds Sparkle's own phased rollout
  (7 client groups, one more every N hours; `0` on `rollout` turns it off). `rollout` / `halt` /
  `resume` / `delete` manage it. Details:
  `references/native-builds.md#auto-update-feeds--sparkle-electron-updater--tauri`.

## windows / linux

```bash
better-update windows release create [<buildId>…] [--channel <name>=latest] [--notes <text> | --notes-file <path>] \
  [--critical] [--rollout <1-100>] [--winsparkle-key-file <path>] [--tauri-key-file <path>] \
  [--environment <env>] [--file <path>]
better-update linux release create [<buildId>…] [--channel <name>=latest] [--notes <text> | --notes-file <path>] \
  [--critical] [--rollout <1-100>] [--tauri-key-file <path>] [--environment <env>] [--file <path>]
better-update windows|linux release list [--channel <name>] [--limit <n>=20]   # --limit at most 100
better-update windows|linux release rollout <releaseId> [--percentage <1-100>]
better-update windows|linux release halt|resume|delete <releaseId>
better-update windows|linux release critical <releaseId> [--off]
```

The `macos release` model for Windows installers and Linux packages (built with `build --platform
windows|linux` or uploaded with `builds upload --platform windows|linux`). `create` without ids
releases the builds of the newest version not yet on the channel — an `.exe` and an `.msi`, or an
AppImage, a deb and an rpm, together. Of builds rebuilt for the same format and architecture (for a
deb also the same package name) it releases only the newest. It signs locally: WinSparkle EdDSA for Windows
(`--winsparkle-key-file` › `$WINSPARKLE_PRIVATE_KEY` › the `--environment`'s variable; refused when
the profile's `winSparklePublicKey` does not match), Tauri minisign for any Tauri format; and
computes an NSIS installer's blockmap for electron-updater differential downloads. It prints the
feed URLs — for Linux debs also the APT repository's key URL and `sources.list` line (one suite
per channel; `--rollout` becomes apt phasing, `halt` drops the deb from the index). Details:
`references/native-builds.md#windows--linux-builds-and-update-feeds`.

## submit

```bash
better-update submit --platform <ios|android> [--profile <name>=production] \
  (--latest | --id <buildId> | --path <ipa/aab|file://> | --url <url>) \
  [--what-to-test <text>] [--service-account-key-id <id>]
```

Submits a build to App Store Connect (iOS) or Google Play (Android), from the
CLI. Exactly one archive source is required (`--latest`/`--id`/`--path`/`--url`); if several are
passed, precedence is `--path` > `--url` > `--id` > `--latest`. `--latest` is the newest **store** build
of the linked project (iOS `app-store` `.ipa`, Android `play-store` `.aab`), and `--id` accepts only
such a build of this project. `--what-to-test` is the iOS TestFlight changelog; `--service-account-key-id`
overrides the Android service account.

In the `eas.json` submit profile, Android `releaseStatus` is `completed`, `draft`, `halted` or
`inProgress`, and `rollout` is a number greater than 0 and less than 1. `inProgress` requires a `rollout`,
and the other statuses refuse one. `--json` returns
`{ status: "submitted", submission }`. When the binary reached the store but a later step failed, the
command exits non-zero and the error envelope's `data` has `uploaded: true`; running it again finishes
the rest without a second upload.

**iOS bundle id.** An iOS submit needs the app's bundle identifier. It uses the submit profile's
`ios.bundleIdentifier` if set, else the bundle id the submitted build recorded (`--id` / `--latest`),
else the Expo config's `ios.bundleIdentifier` (`app.json` / `app.config.*`). It errors only when none
of the three names one, which can happen with `--path` / `--url` in a non-Expo project.

The whole upload runs locally, so a submission record is written to the server **only after the
upload succeeds** — it is a success-only history, not a live status you can poll or cancel. If the
upload fails, no record is created; the failure is printed to the terminal.

**iOS upload auth resolution.** The upload uses, in order: the submit profile's `ascApiKeyId` if set
(a blank/whitespace value counts as absent; it drives the native Build Upload API path below), else
an app-specific password (`appleId` in the submit profile + the `EXPO_APPLE_APP_SPECIFIC_PASSWORD`
env var). This deliberately diverges from `eas submit`, which prefers the password. When the ASC key
is configured but its `.p8` cannot be prepared (e.g. CI without a robot identity to unlock the
vault), the upload degrades to the app-specific-password path with a note instead of being skipped —
a setup that uploaded before the key was added keeps uploading. If neither is configured and the terminal is interactive, `submit`
opens a team-labeled picker over ALL stored vault keys (even a lone key is never auto-picked — it may
belong to a different Apple team than the app being submitted) plus a "create a new ASC API key from
my Apple ID" option — the create path warns about any keys the team already has, since Apple caps
keys per team and a key's `.p8` downloads only once. The resolved id is written back to the submit
profile in `eas.json` so future runs reuse it. With nothing configured in a non-interactive/CI run, or
when no key is chosen, `submit` uploads nothing and exits 5 with the ways to add a credential.

**Unlocking the vault without a prompt.** Decrypting the `.p8` needs the vault. In CI, set
`BETTER_UPDATE_ROBOT` to a robot credential; it carries its own key and never prompts. On a developer
machine, a `--non-interactive` run (or one with `CI` set) cannot ask for the identity passphrase. Run
`better-update credentials unlock` first so the session is cached, or re-run with `--interactive`.
The error names these options.

**iOS uploader: Build Upload API first, `altool` fallback.** With an ASC API key, the `.ipa` goes up
through Apple's native **Build Upload API** (REST: reserve the upload → chunked presigned PUTs →
commit → poll delivery/processing) with a live progress bar (percent + uploaded/total MB) in
interactive terminals; CI, piped output, and `[ios]`-prefixed parallel-build logs get one progress
line per 10% step instead, and `--json` stays silent. `xcrun altool` remains in three cases: (a) the
Apple-ID app-specific-password auth always uses it (the REST API needs an ASC key), (b) it is the
automatic fallback when the Build Upload API is unavailable or unauthorized — detected at the reserve
step, before any bytes move — or when the IPA's version strings can't be read, and (c)
`BETTER_UPDATE_IOS_UPLOADER=altool` forces it. Both paths treat Apple's duplicate-build rejection as
the benign "already uploaded, continue"; the Build Upload API 409s it at the reserve step, so a
duplicate never re-uploads any bytes. `build --auto-submit` uses the same uploader selection.

**A freshly created ASC app is waited out.** App Store Connect takes a while (25 minutes has been seen)
to make a new app usable as an upload target, even after `app-store apps list` shows it. Until then, the
Build Upload API returns 409 "'<id>' is not a valid ID for this relationship" and `altool` reports "a
relationship with an invalid value". Both uploaders treat this as "app not ready yet". They print a
progress line and retry with backoff: 15 s at first, doubling up to 2 minutes, for up to 30 minutes in
total. `BETTER_UPDATE_ASC_APP_WAIT_MINUTES` changes that limit, and `0` turns the wait off. When the
limit runs out, the error says to re-run later and to check that `ascAppId` names this app. A wrong
`ascAppId` produces the same 409. The Build Upload API fails at the reserve step, before any bytes
move, so its retries upload nothing twice. An `altool` retry runs `altool` again from the start.

**What to Test validation.** `--what-to-test` is validated **before** the (slow) upload: it must be non-empty and
≤ 4000 UTF-8 bytes, so an avoidable metadata error never costs a full binary upload. Apple also enforces an
undocumented minimum length (rejecting terse text like `Fix` as "too short") with no published threshold to
pre-check; if it trips post-upload, the error is surfaced clearly and you can fix it without re-uploading via
`testflight build whats-new --latest`.

**Idempotent upload + metadata status.** `submit` reads the `.ipa`'s `CFBundleVersion` and, before uploading,
checks App Store Connect for a build with that number. If it's already there (a prior run uploaded it), `submit`
**skips the upload and goes straight to TestFlight config** — so re-running after a metadata failure just re-applies
the config instead of dead-ending on the "already been used" duplicate-build error (which is itself now treated as
"already uploaded, continue"). Because the binary and its TestFlight config are independent steps, `submit` records
the server submission even when config fails, marking it **metadata-incomplete** and then surfacing the error; the
dashboard shows the uploaded-but-pending build (amber "Metadata pending"; a finished one reads a plain
"Complete", since only the exception is coloured). The record is keyed
on the build number, so the re-run that completes config **updates the same row** rather than adding a duplicate.

**ASC app resolution + auto-create.** Every asc-api-key submit resolves the App Store Connect app record
— the Build Upload API uploads into it, and TestFlight config (when `--what-to-test` or submit-profile
`groups` are set: "What to Test" + beta-group assignment after the upload) targets it. `submit` uses the
profile's `ascAppId` if set, else looks the app up by bundle id (headless, via the ASC key), and — if it
still doesn't exist and the terminal is interactive — offers to create it from your Apple ID
(`App.createAsync`: name from the submit profile's `appName` if set, else a _required_ prompt pre-filled
with the best default (app.json `expo.name` for Expo projects, else the better-update project name) —
the prompt re-asks on a blank value, since Apple rejects an empty name; SKU = bundle id, locale en-US;
`companyName` from the profile or the signed-in team name, which Apple requires for the first app on a
brand-new organization account). The resolved `ascAppId` is written back to `eas.json`. The bundle id
must already be registered in your Apple Developer account (a build or `credentials` run does this).
When the app can't be resolved: with TestFlight config requested the submit fails loudly; without it the
upload just falls back to `xcrun altool` (which doesn't need the app record). Non-interactive runs with
no resolvable app skip config with guidance.

## testflight

Manage the TestFlight beta lifecycle directly on App Store Connect — **headless and CI-safe**: every command
authenticates with a stored ASC API key (`.p8`, signed into a JWT), never a cookie session.

```bash
# Beta groups
better-update testflight group list                                        # list beta groups for the app
better-update testflight group create --name "QA" [--no-internal] \         # create a group (internal by default)
  [--public-link] [--public-link-limit <1-10000>]
better-update testflight group delete (--id <id> | --name <name>)          # delete a group
better-update testflight group add-build (--build <id> | --build-version <n>) \   # assign a build to a group
  (--group <name> | --group-id <id>)

# Testers
better-update testflight tester list [--group <name> | --group-id <id>]    # all testers, or one group's
better-update testflight tester add --email <e> [--first-name <f>] [--last-name <l>] \
  (--group <name> | --group-id <id>) [--invite]                            # add one tester (+ optional invite email)
better-update testflight tester import --from <file|json> \                # bulk-import [{email,firstName,lastName}]
  (--group <name> | --group-id <id>)
better-update testflight tester remove --email <e> \
  ((--group <name> | --group-id <id>) | --delete)                          # remove from a group, or --delete entirely

# External beta review (a build moves through Apple's beta app review)
better-update testflight review submit  (--build <id> | --build-version <n>)   # submit a build for beta review
better-update testflight review status  (--build <id> | --build-version <n>)
better-update testflight review withdraw (--build <id> | --build-version <n>)
better-update testflight review set-detail [--contact-email <e>] [--contact-first-name <f>] \
  [--contact-last-name <l>] [--contact-phone <p>] [--demo-account-name <n>] \
  [--demo-account-password <pw>] [--demo-required | --no-demo-required] [--notes <text>]   # app-level review contact + demo

# Build "What to Test"
better-update testflight build whats-new (--build <id> | --build-version <n> | --latest) \
  [--locale en-US] (--whats-new <text> | --text-file <path>)

# Tester feedback (read-only)
better-update testflight feedback list [--type screenshot|crash|all] \        # newest first, both kinds by default
  [--build <id> | --build-version <n>] [--platform ios|mac|tv|vision] \
  [--device-model iPhone14,2] [--os-version 18.2] [--tester-email <e>] [--limit 50]
```

`testflight group create` is the unblocker for `submit ios`, which hard-fails (`TESTFLIGHT_GROUP_NOT_FOUND`)
when the submit profile names a group that does not exist yet. Internal groups (`--internal`, the default)
admit only App Store Connect users; `--no-internal` makes an external group (public testers, needs beta review).

- **`tester import`** adds the testers one by one and reports each (`ASSIGNED` / `FAILED` with Apple's reason), so
  one refused tester does not stop the rest. It fails only when Apple refuses all of them. `firstName` and
  `lastName` are required for every row.
- **`review withdraw`** may be refused: Apple documents no way to withdraw a beta review with an API key. When it
  is, withdraw the build in App Store Connect.
- **`tester remove`** removes a tester from a single group by default; `--delete` removes the tester account
  entirely (from every group + the app).
- **`review set-detail`** demo password: pass `--demo-account-password`, or set `BETTER_UPDATE_DEMO_ACCOUNT_PASSWORD`
  to keep it out of shell history. It is never echoed.
- A **build** is selected by `--build <ascBuildId>` or `--build-version <CFBundleVersion>` (the build number); the
  latter resolves the uploaded build for the app. The same number can exist for several versions or platforms: the
  command then fails, lists the matching builds, and asks for `--build`. `apple builds` works the same way.
- **`feedback list`** reads what testers send from the TestFlight app — Apple keeps screenshot feedback and crash
  feedback in two sibling collections, so both are fetched concurrently with the same filter and merged
  newest-first (`--type` narrows to one). It is read-only: the ASC API has no reply endpoint. Each row names its
  build (from the response's `included`), so a crash wave can be pinned to a build number without a second query.
  Screenshot **URLs are short-lived** (each carries its own `expiresAt`) and are surfaced in `--json` only — the
  human table shows a `Shots` count and the comment's first 60 characters, with control characters neutralised
  (tester comments are untrusted text). The crash **log text** is not fetched by the list: it needs one extra
  request per row (`GET /v1/betaFeedbackCrashSubmissions/{id}/crashLog`); the submission's
  device/OS/battery/uptime metadata is included.
  - `--limit` is a true cap: paging stops as soon as it is met, so a small `--limit` costs one request (Apple's
    page size is clamped to its 200 maximum and higher limits page). Filters go server-side except
    `--device-model`, which is matched client-side because ASC reads a comma in a filter value as a multi-value
    OR separator and every device identifier contains one (`iPhone14,2`).
  - `--build` / `--build-version` are validated against **this** app (and `--platform`, for a build number shared
    across platforms), so a wrong or foreign build id fails loudly instead of silently listing nothing.
- **`build whats-new`** additionally accepts `--latest` (newest uploaded build, precedence `--build` > `--build-version`
  > `--latest`) so you can fix "What to Test" on the last upload without looking up its build number — e.g. after a
  > `submit` where the text was rejected as too short. It edits the build's `betaBuildLocalizations` in place (no
  > re-upload). "What to Test" text is validated client-side before the call: it must be non-empty and ≤ 4000 UTF-8
  > bytes. Apple additionally enforces an **undocumented** minimum (a terse string like `Fix` is rejected as "too
  > short"); there is no published threshold to pre-check, so that rejection is surfaced with a clearer message.

### Shared App Store Connect resolution (testflight + app-store)

Every `testflight`/`app-store` command resolves three things, in this precedence:

- **ASC API key** — `--asc-api-key-id` flag › submit profile `ios.ascApiKeyId` › an interactive
  team-labeled picker over ALL stored keys plus a "create from my Apple ID" option (a lone stored key
  is never auto-picked — it may belong to a different Apple team); a picked id is written back to the
  submit profile. Non-interactive runs with nothing configured error with guidance. The `.p8` is
  decrypted locally; the server stays zero-knowledge.
- **App** — `--app-id` flag › profile `ios.ascAppId` › `App.findAsync` by bundle id (`--bundle-identifier`
  flag › profile `ios.bundleIdentifier`).
- **Profile** — `--profile` (default `production`) selects which `eas.json` submit profile to read the
  above from. A missing submit profile is tolerated when the flags supply everything.

Common flags on every leaf: `--profile`, `--asc-api-key-id`, `--app-id`, `--bundle-identifier`, and
(where a version is involved) `--platform` (`ios` default, `mac`, `tv`, `vision`).

## app-store

Drive the App Store **release pipeline** on App Store Connect — headless / CI-safe (ASC API key, same as
`testflight`), except `privacy` and `apps create`, which need an Apple ID login.

```bash
# Editable "App Store" version
better-update app-store version list
better-update app-store version create --version <x.y.z> [--platform ios]
better-update app-store version set [--build <ascBuildId> | --build-version <CFBundleVersion>] \
  [--version <x.y.z>] [--release-type AFTER_APPROVAL|MANUAL|SCHEDULED] [--earliest-release-date <iso8601>]
better-update app-store version localize --locale en-US \
  [--whats-new <text>] [--description <text>] [--keywords <csv>] \
  [--promotional-text <text>] [--marketing-url <url>] [--support-url <url>]

# Review pipeline
better-update app-store status        # editable / in-review / pending-release / live slots + review submission
better-update app-store submit        # submit the editable version for App Review (idempotent)
better-update app-store cancel        # cancel the in-progress review submission
better-update app-store release        # release a version that is "Pending Developer Release"
better-update app-store reject        # alias of `cancel`
better-update app-store review-detail set [--contact-email <e>] [--contact-first-name <f>] \
  [--contact-last-name <l>] [--contact-phone <p>] [--demo-account-name <n>] \
  [--demo-account-password <pw>] [--demo-required | --no-demo-required] [--notes <text>]

# Phased (staged) release
better-update app-store rollout start | status | pause | resume | complete

# Store listing metadata (App Info) + categories
better-update app-store info show
better-update app-store info localize --locale en-US [--name <n>] [--subtitle <s>] \
  [--privacy-policy-url <url>] [--privacy-choices-url <url>] [--privacy-policy-text <text>]
better-update app-store info set-categories [--primary <ID>] [--secondary <ID>] \
  [--primary-subcategory-1 <ID>] [--primary-subcategory-2 <ID>] \
  [--secondary-subcategory-1 <ID>] [--secondary-subcategory-2 <ID>]
better-update app-store categories list [--platform ios|mac|tv|vision]

# Age rating (authored from a JSON document)
better-update app-store age-rating get
better-update app-store age-rating set --from <file|json>

# App Privacy nutrition label (declarative; cookie-only: Apple ID login, no --asc-api-key-id, not for CI)
better-update app-store privacy get
better-update app-store privacy set --from <file|json>    # array of { category, protection?, purpose? }
better-update app-store privacy publish                    # make the label public
better-update app-store privacy clear                      # delete every declared usage

# Account inventory + commercial
better-update app-store apps list                          # every app the ASC key can see (account-scoped)
better-update app-store pricing show                       # current price schedule (base territory + manual customer prices)
better-update app-store availability show                  # territories the app is available in (~175)
better-update app-store territories list                   # every territory id + currency (account-scoped reference)
better-update app-store availability set (--territories USA,GBR | --add USA --remove GBR)   # set availability
better-update app-store config pull [--out app-store.json]                    # editable version's per-locale copy → JSON
better-update app-store config push --from app-store.json                     # apply per-locale copy from JSON

# Register a new app record (cookie-only: Apple ID login, App Manager role)
better-update app-store apps create --name "<App Name>" --bundle-identifier com.acme.app \
  [--sku <sku>] [--primary-locale en-US] [--company-name "<Seller>"]
```

- **`version create`** is idempotent: it creates the editable version or renames the current one, so
  re-running with the same version is a no-op.
- **`version set`** mutates the editable version: `--build`/`--build-version` attaches a build (the latter
  looks the build number up within `--platform` and the target version), `--release-type`/`--earliest-release-date`
  control when an approved version ships. With `--version`, the rename happens before the build is attached.
- **`submit`** is idempotent: a submission that is waiting for or in review is reported with its state, not
  duplicated (Apple allows one in-flight submission per app). After a rejection (`UNRESOLVED_ISSUES`) it marks
  the rejected items as resolved and submits again. Requires an editable version with a build attached.
  **`cancel`** (or its alias **`reject`**) pulls the submission back.
- **`release`** only works on a version in "Pending Developer Release" (approved + set to manual release).
- **`rollout start`** enables a 7-day phased release on the version that goes out next: awaiting release › in
  review › editable. It cannot start on a version that is already live. The other rollout commands act on the live
  version while its phased release is `ACTIVE` or `PAUSED`, else on the next version that has one set up.
  `complete` releases to 100% immediately.
- **`info`** is the store-listing metadata (store name/subtitle/privacy URL/categories) on `AppInfo` — distinct
  from `version localize`, which is the per-version copy (release notes/description/keywords). Category ids come
  from `app-store categories list`. `info localize` needs `--name` for a locale the listing does not have yet.
- `info localize`, `info set-categories`, `version localize`, `config push` and `review-detail set` write only what
  you pass; everything else keeps its value.
- **`age-rating set`** and **`privacy set`** are authored from a JSON document (`--from <file>` or inline JSON),
  not a flag matrix. Fields left out of the age-rating document keep their current answer; `null` clears
  `kidsAgeBand` and `developerAgeRatingInfoUrl`. `privacy set` replaces all declarations, then `privacy publish`
  makes the label public. The four `privacy` commands use an Apple ID session: run them on your own machine, and
  never copy such a session into CI.
  `review-detail set` sources the demo password from `--demo-account-password` or
  `BETTER_UPDATE_DEMO_ACCOUNT_PASSWORD` (never echoed).
- **`apps list`** is account-scoped (no app resolution — only `--profile`/`--asc-api-key-id`); `pricing show`
  and `availability show` are app-scoped and read-only. `pricing show` surfaces the base territory plus each
  manual price's territory, price-point id and customer price; it prints "no price schedule" when the app was
  never priced. Setting price is out of scope (use ASC web).
- **`apps create`** registers a new app record (`App.createAsync`) — **cookie-only** (Apple ID login, App
  Manager role); the bundle id must already be registered. `--company-name` defaults to your Apple team name.
  Apple's rejection codes (insufficient role / bundle id not registered / name taken) surface as hints.
- **`availability set`** updates the app's territories (Token/CI-safe) and writes only the ones that change:
  `--territories` REPLACES the whole set; `--add`/`--remove` read-modify-write the current set (mutually
  exclusive with `--territories`). It refuses to set zero territories (which would delist the app) and any
  id Apple does not know, in `--remove` too. Additions go first: when Apple refuses one, nothing is removed. Ids
  come from `app-store territories list`.
- **`config pull/push`** is the `eas metadata` parity aggregator over the editable version's **per-locale copy**
  only (release notes / description / keywords / promo text / marketing+support URLs). `pull` writes a JSON doc
  (stdout or `--out <file>`); `push --from <file|json>` applies it, skipping locales with no copy. Pricing,
  age-rating, privacy, and screenshots stay in their own commands (not in this document).

## reviews

Read and respond to App Store **customer reviews** — headless / CI-safe (stored ASC API key).

```bash
better-update reviews list [--rating 1-5] [--territory USA] [--limit 50]   # newest first; shows reply state
better-update reviews reply --review <reviewId> (--body <text> | --text-file <path>)
```

- **`reviews list`** is app-scoped (shares the ASC resolution above); `--rating` filters by star count,
  `--territory` by App Store country code.
- **`reviews reply`** posts a public developer response (`CustomerReviewResponse.createAsync`). It starts in
  `PENDING_PUBLISH` and becomes `PUBLISHED` after Apple moderation; there is no update API, so editing a reply
  means delete + recreate. Only `--profile`/`--asc-api-key-id` are needed (the review id is global).

## app-review (Apple App Review / Resolution Center)

Communicate with **Apple App Review** about a submission — read rejection threads, see the guideline codes,
reply. **Cookie-only** (Apple's Iris API has no JWT equivalent): logs in via `apple login` (2FA) and fails
with a clear error under `--non-interactive` / CI. App-scoped (shares the ASC app resolution; no ASC key
needed). Threads anchor on the app's in-progress review submission (which includes the rejected
`UNRESOLVED_ISSUES` state — exactly when App Review chat is live).

```bash
better-update app-review list                                          # threads on the open submission
better-update app-review view --thread <threadId>                      # full transcript (HTML → plain text)
better-update app-review rejections --thread <threadId>               # guideline section / code / description
better-update app-review reply --thread <threadId> (--body <text> | --text-file <path>)
```

- Typical loop after a rejected `app-store submit`: `app-review list` → `app-review rejections --thread <id>`
  (guideline codes like `2.5.4`) → `app-review reply --thread <id> --body "…"`.
- Replies are **text only** (Apple's Iris has no attachment-upload model) and write to your live submission.
  `view` renders the HTML `messageBody` as plain text for humans; the JSON payload carries the raw HTML.

## metadata (store media)

Manage App Store **screenshots and preview videos** — headless / CI-safe (stored ASC API key). All media
lives on the **editable** App Store version (the one in "Prepare for Submission"), so create/attach a version
first (`app-store version create`). Shares the ASC resolution above (`--profile` / `--app-id` / `--platform`).

```bash
better-update metadata media list [--locale en-US]            # screenshot + preview sets and their counts
better-update metadata media sync --dir <root> [--prune] [--dry-run]   # declaratively push a directory tree
better-update metadata screenshots upload --locale en-US --device APP_IPHONE_67 \
  (--dir <folder of .png/.jpg> | --file <image>) [--replace]
better-update metadata screenshots clear --locale en-US [--device iphone-67]
better-update metadata previews upload --locale en-US --device IPHONE_67 --file demo.mp4 \
  [--frame-time 00:00:05:01]
```

- **`--device`** accepts the exact App Store Connect class (`APP_IPHONE_67`, screenshots; `IPHONE_67`,
  previews) or a friendly alias without the `APP_` prefix (`iphone-67`, `ipad-pro-3gen-129`, `apple-vision-pro`,
  `desktop`). The same names are the directory names `media sync` expects.
- **`media sync`** walks `<root>/<locale>/<device>/*.png` and makes each remote device set match the local
  files (delete the set's screenshots, re-upload in **numeric-aware** name order, so `2.png` precedes
  `10.png`). `--dry-run` prints the plan without mutating anything; `--prune` additionally empties remote device
  sets that a **locally-present** locale does not declare (a locale absent from the tree is never touched). Two
  directories that resolve to the same device (e.g. `iphone-67` + `APP_IPHONE_67`) are rejected. Every file is
  checked before the first change, here and in the `upload` commands. When a locale fails, the ones already
  running finish, later ones are not started, and the error names both groups. Apple uploads
  are native AssetAPI (reserve → PUT → commit → poll) — no altool shell-out — and each upload waits for processing.
- **`screenshots upload`** appends to the device set; pass `--replace` to clear it first. Missing locales /
  device sets are created on demand. **`screenshots clear`** deletes a locale's screenshots (one device with
  `--device`, or all of them); the sets themselves persist (Apple has no set-delete).
- **`previews upload`** waits for Apple's transcode (minutes); `--frame-time` is the poster frame in
  `HH:MM:SS:FF` (4-segment, e.g. `00:00:05:01`).

## credentials — App Store Connect inventory + identifiers

Beyond the signing **vault** (see `references/credentials.md`), the `credentials` group exposes
App Store Connect inventory + capability/identifier management. The reads and the Token-based creates are
headless on a stored ASC API key (`--profile` / `--asc-api-key-id`, no app resolution); App Clip creation and
ASC-key revoke are **cookie-only** (Apple ID login).

```bash
better-update credentials certificate list                 # signing certificates (type, serial, expiry, status)
better-update credentials bundle-id list                   # registered App IDs (identifier, name, platform, seed)
better-update credentials bundle-id create --identifier com.acme.app [--name "<Display>"]   # register an App ID (CI-safe)
better-update credentials bundle-id create --identifier com.acme.app.Clip --app-clip \      # App Clip (cookie-only)
  --parent com.acme.app
better-update credentials profile list                     # provisioning profiles (type, state, uuid, expiry)
better-update credentials capability list    (--bundle-id <ascId> | --identifier <com.acme.app>)
better-update credentials capability enable  (--bundle-id <ascId> | --identifier <com.acme.app>) \
  --capability PUSH_NOTIFICATIONS                           # turn a capability ON (validated against CapabilityType)
better-update credentials revoke asc-key [--id <localKeyId>] [--keep-local]   # revoke on Apple + reconcile vault (cookie)
```

- **`bundle-id create`** registers a new App ID (`BundleId.createAsync`, Token/CI-safe). With `--app-clip` it
  creates an App Clip identifier (`{parent}.Clip`) under `--parent` — that path is **cookie-only** (Apple ID login).
- **`revoke asc-key`** revokes the App Store Connect API key on Apple (`ApiKey.revokeAsync`, irreversible) and
  deletes the local vault row (`--keep-local` keeps it). Cookie-only. Without `--id` it asks which key and always confirms, even when only
  one is stored.

- **`capability enable`** validates `--capability` against Apple's `CapabilityType` and turns it `ON`. Capabilities
  with per-type option variants (Data Protection, iCloud, Sign In with Apple, Push) are enabled with their default
  option. Pass the App ID by its ASC id (`--bundle-id`) or its bundle identifier (`--identifier`). Works with an ASC
  API key (CI-safe) or an Apple ID session; a capability already on is left alone.

## devices

Apple device registration (UDIDs) for ad-hoc / development provisioning.

```bash
better-update devices add [--udid <udid>] [--name <name>] [--device-class <IPHONE|IPAD|MAC|UNKNOWN>] \
  [--apple-team-id <uuid>] [--invite] [--expires-in <ttl>=24h] [--no-qr]   # --udid direct, or --invite for a self-service URL
better-update devices list [--device-class <…>] [--apple-team-id <uuid>] [--query <q>] [--enabled | --no-enabled] [--page <n>=1] [--limit <n>=20]
better-update devices view <id>
better-update devices sync [--apple-team-id <uuid>] [--asc-api-key-id <id>] [--no-push] [--no-pull]   # sync with App Store Connect
better-update devices rename <id> [--name <new-name>]
better-update devices enable <id>
better-update devices disable <id>
better-update devices delete <id> [--yes]
```

`--apple-team-id` is the internal team UUID (not the Apple Team Identifier). `devices sync` requires
`--apple-team-id` or `--asc-api-key-id`; a team with no stored ASC key offers (interactively) to
create one from an Apple ID login on the spot. Sync reconciles by UDID against the whole org roster:
team-less devices (added without `--apple-team-id`) are pushed to Apple and **claimed** into the
synced team, and a UDID Apple lists more than once is collapsed to one row. It pushes only devices that
are enabled here. A device disabled on the Apple portal is neither imported nor registered again; the
command names it. Macs are registered as macOS devices.

Without `--device-class`, a `--udid` in UUID form (8-4-4-4-12) is registered as `MAC`, anything else and
`--invite` as `IPHONE`. Pass `IPAD` for an iPad.

`--expires-in` takes hours or days, `1h` to `168h` (`24h`, `7d`). `devices list --limit` is at most 100.

## Access control

There are no `groups`/`policies` commands: access control is GitLab-style RBAC — fixed org roles
(owner/admin/member) plus per-project roles (maintainer/developer/reporter). Human roles are managed
in the web dashboard; robots are project-scoped (`credentials robot create --project/--role` above —
one robot = one project, fixed at creation, + one role, which `robot update` can change). Org credentials must be **bound** to a
project to be usable there (`credentials bindings` above; credential creation from project context
auto-binds). See `references/access-control.md` for the model (including protected environments,
protected credentials, and the build-time "must be bound" rule).

## webhooks

```bash
better-update webhooks list
better-update webhooks create --name <name> --url <url> --events <csv> [--project-id <id>]
better-update webhooks view <id>
better-update webhooks update <id> [--name <name>] [--url <url>] [--events <csv>] [--enable] [--disable]
better-update webhooks delete <id> [--yes]
```

**Webhook events are not delivered yet.** These commands only store the subscription, and say so on
stderr. Do not build a workflow on one.

Allowed `--events`: `update.published`, `build.completed`. `--url` is http or https. The signing secret is returned **once** at
creation. `update` uses two separate boolean flags `--enable` / `--disable` to set the enabled state.

## Exit codes

Use these in CI to branch on failure type. An answer the API does not declare (a 429 or a 5xx, also from
a proxy) exits 1 with the tag `ServerError`, the status and the server's own message.

A request to the server gets 60 seconds for its whole answer. Reads are sent again after a dropped
connection or a timeout. So are the steps of a build upload or a publish that the server takes twice
without harm: reserving the build, completing it and its install artifact, debug artifacts, Sparkle
deltas and sourcemap, and registering the assets of an update. Any other write, `submit` included, is
sent again only when it never left (connection refused, unknown host): after another failure the
message says "The server may have applied this change already". Look (`update list`, `webhooks list`,
…) before you run such a command again, or you may do it twice.

Two failures come from outside the command. `CliRetiredError` (exit 1): the server no longer accepts
this CLI version, so upgrade it. `EarlyExitError` (exit 1): the project's `app.config.js`, or something
it loads, called `process.exit` or threw after it returned; stderr has what it printed.

When stdout goes to a file that cannot take the output (a full disk), the command says so on stderr and
exits 1, although it did its work.

| Code | Meaning                                                                                                                                                                                                                      |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | Success.                                                                                                                                                                                                                     |
| `1`  | General failure (e.g. `fingerprint compare` mismatch; also resource-not-found / 404).                                                                                                                                        |
| `2`  | Validation / usage error (unknown or bad flag, missing required arg — `UsageError` in `--json`; `fingerprint` resolution error; a prompt refused under `--json`/`--non-interactive`/CI, incl. `login` without a TTY).        |
| `3`  | Auth required or expired (also a refused robot token); `build` / `update publish` with uncommitted changes, or a failing `git status`, and no `--allow-dirty`.                                                               |
| `4`  | Project not linked (run `init`); also Apple Developer auth / interactive-prohibited in the Apple-portal commands (`apple login`, `credentials generate push-key`/`asc-key`/`merchant-id`, `credentials revoke`).             |
| `5`  | Missing signing credentials (`build`, `credentials regenerate-profile`), `submit` with no upload credentials, a missing/invalid `credentials.json`, or a `credentials sync pull` that cannot tell which credential to write. |
| `6`  | Tooling/build failure: `doctor` check failed, plus local build / keychain / provisioning / native-run / credential-generation failures and filesystem errors.                                                                |
| `7`  | Publish/upload pipeline failure (artifact reserve/upload/complete, presigned-URL expiry, env export, bsdiff/patch generation, `update publish`).                                                                             |
