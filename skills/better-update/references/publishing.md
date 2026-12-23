# Publishing updates

A "publish" creates a new **update group** — a JS bundle plus its assets — and registers it under a
**branch** for a specific runtime version. Devices on a channel that points at that branch (with a
matching runtime version) pick it up on their next manifest check.

```
  publish ──► branch ◄── channel ──► device
```

You publish to a _branch_. A _channel_ points at a branch. Devices read the channel baked into their
build and fetch from the manifest URL in `app.json`.

## Prerequisites

- Logged in: `better-update login`.
- Project linked: `better-update init` (writes `projectId` into `app.json`).

## Basic publish

```bash
better-update update publish --branch main --message "Fix login crash on iOS 17"
```

The CLI runs `expo export` internally, hashes every output, uploads to the server (which streams to
R2 via presigned URLs), and registers the update group. **You do not run `expo export` yourself.**
Typical output:

```
✓ Exported (4.2s)
✓ Uploaded 1 bundle, 23 assets (3.1s)
✓ Update group e7f3… published to branch main
```

### Which project it publishes to

The linked **`projectId`** — the same id `status`, `branches` and `env` read, resolved as
`BETTER_UPDATE_PROJECT_ID` > `eas.json` `projectId` > `app.json` `extra.betterUpdate.projectId`. The
Expo `slug` does **not** choose the destination. The interactive confirmation names the target
(`Project: <name> (<slug>) · <id>`), and the CLI warns whenever the config's slug belongs to a
different project — Expo derives `slug` from the app `name` when it is unset, so two apps in one org
can easily share one, and the slug used to decide the target.

## All `update publish` flags

| Flag                                    | Default      | Notes                                                                                                                                                                                                       |
| --------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--branch <name>`                       | —            | Target branch. Created, with a channel of the same name, when it does not exist yet.                                                                                                                        |
| `--channel <name>`                      | —            | Route via a channel name (resolves to its branch) instead of `--branch`. A channel that doesn't exist yet is auto-created on first publish, linked to a new branch of the same name (EAS parity).           |
| `--platform <ios\|android\|all>`        | `all`        | Restrict the publish to one platform.                                                                                                                                                                       |
| `--message <text>`                      | —            | Free-form description. Shows in the console + audit log.                                                                                                                                                    |
| `--environment <name>`                  | `production` | Which env-var environment to inject during export (default from `--profile`, resolved like EAS when it sets none).                                                                                          |
| `--profile <name>`                      | —            | eas.json build profile: its `environment` picks the scope and its `env` block overlays the server vars (profile wins) — same merge as `build`.                                                              |
| `--auto`                                | off          | Skip all interactive prompts (use in CI).                                                                                                                                                                   |
| `--clear`                               | off          | Drop existing assets before upload (full re-upload).                                                                                                                                                        |
| `--rollout-percentage <1-100>`          | —            | Initial update-level rollout. Omit for 100%.                                                                                                                                                                |
| `--input-dir <path>`                    | —            | Publish a pre-built `expo export` dir (pair with `--skip-bundler`).                                                                                                                                         |
| `--skip-bundler`                        | off          | Don't run `expo export`; requires `--input-dir`.                                                                                                                                                            |
| `--emit-metadata`                       | off          | Write `eas-update-metadata.json` after publishing, into `--input-dir`, else `dist/`. `--json` names it in `metadataFile`.                                                                                   |
| `--no-bytecode`                         | off          | Disable Hermes bytecode (emit raw JS).                                                                                                                                                                      |
| `--source-maps`                         | **on**       | Emit JS source maps and store the launch bundle's map with the update for crash symbolication (`--no-source-maps` to skip). Auto-skipped with a warning on Expo CLIs whose `expo export` predates the flag. |
| `--private-key-path <path>`             | —            | RSA PEM to code-sign the rendered manifest (reads the cert from `app.json`).                                                                                                                                |
| `--allow-dirty`                         | off          | Proceed with uncommitted changes, or when git cannot tell.                                                                                                                                                  |
| `--patch-base-window <n>`               | `10`         | Max recent updates to bsdiff-patch against (`0` = embedded baseline only).                                                                                                                                  |
| `--no-patches`                          | off          | Skip bsdiff patch generation (on by default).                                                                                                                                                               |
| `--manifest-body-file <path>`           | —            | Pre-built signed manifest body (both platforms).                                                                                                                                                            |
| `--signature-file <path>`               | —            | Pre-built signature for the manifest body.                                                                                                                                                                  |
| `--certificate-chain-file <path>`       | —            | Cert chain that signed it.                                                                                                                                                                                  |
| `--manifest-body-file-ios` / `-android` | —            | Per-platform override (same trio of `*-file-{ios,android}`).                                                                                                                                                |

The `*-file-{ios,android}` variants exist when you want a different signed payload per platform.

Patches never fail a publish. A base is skipped, with the reason printed, when its diff takes more than 60
seconds or the patch is over 7/8 of the full bundle; no base gets a patch when the bundle file has changed
since it was uploaded (another build writing into `--input-dir`). Those devices download the full bundle.

## Embedded baselines (patches for devices still on the binary's bundle)

`update embedded:upload --platform <p> --bundle <path> --embedded-id <uuid>` registers the JS bundle baked
into a native build, keyed by its `app.manifest` id. Pass the `--profile` the build used: with the
`fingerprint` policy, or a config that reads the variables, the baseline otherwise gets another runtime
version and is never used. Every later publish then also diffs against it (`--patch-base-window 0` = only
against it), so a device still running the binary's own bundle downloads a patch instead of the full
bundle.

Only some devices can apply that patch, and the server cannot tell which (no request header carries
the expo-updates release), so it offers the patch to every device on the binary:

- **expo-updates 55.0.31 / 56.0.27 / 57.0.23 / 58.0.1 or later**: applies it against the bundle
  inside the app binary. Nothing to configure.
- **Older 55–58 releases**: apply it only when the binary was built with
  `EX_UPDATES_COPY_EMBEDDED_ASSETS=1` (iOS: `"updatesCopyEmbeddedAssets": "true"` in
  `ios/Podfile.properties.json`; Android: `EX_UPDATES_COPY_EMBEDDED_ASSETS=true` in
  `android/gradle.properties`, or the env var at build time). Without it the patch fails on the
  device, which then downloads the full bundle: insights count one patch **and** one full download
  per device, so the baseline costs bandwidth instead of saving it.
- **Before 55**: no bsdiff support; the baseline is never used.

`embedded:upload` reads the project's installed `expo-updates` and the native copy flag (plus the
env var in its own shell) and warns when the patch would fail. It never blocks. If the warning
applies, upgrade expo-updates (or set the flag) and rebuild, or delete the baseline with
`update embedded:delete <uuid>` so publishes stop diffing against it. Rebuilding is needed either
way: the fix is in the binary's native code, so an OTA update cannot change it.

## Runtime version

The CLI reads `runtimeVersion` from `app.json` (or computes it via the configured policy) and stores
it on the update. **Manifests are only served to devices whose installed binary advertises a matching
runtime version.** If no installed build matches, no device receives the update — verify with
`better-update fingerprint generate` and `better-update builds compatibility-matrix`.

Policies:

- **appVersion** — compatible with builds sharing `app.json` `version`. Bump `version` whenever you
  change native code.
- **nativeVersion** — `app.json` `version` combined with the native build number (Android
  `versionCode` / iOS `buildNumber`). Bump the version or the build number when native code changes.
- **fingerprint** — a hash of native sources (`ios/`, `android/`, native deps). Same hash → same runtime.
  Recommended for projects with custom native code. The hash includes the variables pulled for
  `--environment` / `--profile`, so publish with the ones the build used, and give the same flags to
  `fingerprint generate` / `compare`. An app config that reads `EAS_BUILD_*` or `BETTER_UPDATE_BUILD_*`
  cannot match, because only a build sets those: keep them out of the config. `publish` warns when no
  recorded build of the platform has the resulting runtime version. Use the same CLI version on laptops and
  in CI: a CLI from before this change can compute another hash for the same commit. That can also happen
  without such variables: when a generated `ios/` or `android/` is present but ignored by git, when the
  `.xcodeproj` lies deeper than directly in `ios/`, or with `android/app/build.gradle.kts`. Start the first
  publish after the upgrade with a small `--rollout-percentage`, and publish again instead of promoting an
  older update, which keeps its old runtime version.
- **sdkVersion** — tied to the Expo SDK major. Only safe for Expo-Go-style apps without custom native
  modules.

## Single-platform publish

```bash
better-update update publish --branch main --platform ios --message "iOS-only WebView fix"
```

### When one platform fails

With `--platform all`, platforms publish one after another and each update is live as soon as it is
created. If iOS publishes and then Android fails (export error, upload error, …), iOS stays live. The
command fails with Android's own error tag and exit code (here `BuildFailedError`, exit 6; a crash
exits 1 as `Unknown`) and lists the live updates after the message. Under `--json` they ride in the
error envelope's `data`:

```json
{
  "schemaVersion": 1,
  "ok": false,
  "command": "update.publish",
  "error": { "code": 6, "tag": "BuildFailedError", "message": "…" },
  "data": {
    "published": [{ "platform": "ios", "updateId": "<updateId>", "groupId": "<groupId>" }],
    "failedPlatform": "android"
  }
}
```

Finish with `update publish --platform android` (a new group), or undo the live iOS update. Once
anything is live the CLI never auto-logs-in and retries, since that would publish iOS a second time.
A platform is live once its update row exists: a failure in its later phases (sourcemap upload,
patch precompute) still lists it, even when it is the first platform. A failure before the first
row exists leaves nothing live and carries no `data`. Ctrl-C after a platform went live prints the
live updates to stderr before exiting.

One case is open: the connection broke, or you pressed Ctrl-C, while an update was being created. The
message then says that the update may be live already. The CLI does not send the request again, so check
`update list` before you publish again.

## Promote an update across channels

Publish once to staging, promote to production after QA — no re-export, no second upload:

```bash
better-update update publish --branch staging --message "v1.4 candidate"
better-update update list --branch staging --limit 1        # get its id
better-update update promote <updateId> --channel production
```

`promote` creates a new update record on the target channel that references the **same** bundle and
assets — no extra bytes for devices to download.

**Signed projects.** The id in a signed manifest is the update's id, so an update signed once cannot be
promoted or republished unchanged: without a replacement manifest the server answers 400, and with the
signed manifest that is already in use 409. Sign it again while promoting:

```bash
better-update update promote <updateId> --channel production --private-key-path ./private-key.pem
```

This gives the manifest a new id and time and signs it with the certificate from the app config. It needs a
server at least as new as this option, and a source that has a stored manifest. With an offline key, pass
`--manifest-body-file` / `--signature-file` / `--certificate-chain-file` instead (a new `id`, a new
`createdAt`, and the new id in `launchAsset.url`), or point the channel at the branch
(`channels update`), which needs no new signature. The `sig` value must be base64 with its `=` padding
and without spaces: the server refuses other forms, because iOS cannot decode them.

## Inspect & edit

```bash
better-update update list --branch main --platform ios --limit 20 --offset 1   # paginated list
better-update update view <updateId>                                           # one update: branch, platform, runtime, rollout %, rollback?, message
better-update update edit [groupId] --rollout-percentage 50                     # set the rollout % for a whole group (interactive picker if no id)
better-update update sourcemap <updateId> [--output <path>]                     # download the stored JS sourcemap (default ./<updateId>.map)
```

`update sourcemap` downloads the sourcemap stored at publish time (see `--source-maps`, on by
default) so a crash from an OTA-updated app can be symbolicated. Storage is best-effort: a publish
made with `--no-source-maps` (or an older CLI) has none.

`update list` shows size, R2 keys, signing status, and (where wired) install counts. The web console
mirror is **Project → Updates**.

## Republish (flexible cross-target copy)

`promote` targets a channel; **`republish`** is the general form — copy any update (by group, update,
branch, or channel) to another branch or channel, preserving the runtime version, no re-upload:

```bash
better-update update republish --branch staging --to-channel production [--rollout-percentage 10]
better-update update republish --update <updateId> --to-branch <branchId> --platform ios
```

Exactly one source (`--group`/`--update`/`--branch`/`--channel`) and one destination
(`--to-branch`/`--to-channel`) are required. `--rollout-percentage` applies from the first moment, so the
copy never reaches everyone first; a server too old for that refuses the command. With `--branch` or
`--channel`, the newest update is copied. If it was pulled to 0%, or one platform of its group was, the
command refuses and publishes nothing: name the source with `--group` or `--update`, or pick the live
platform with `--platform`. Signed updates cannot be republished unchanged: use
`promote --private-key-path`.

## Audit log

Every publish, promote, rollback, and rollout change is recorded with actor, timestamp, and diff. Channel
rollouts, pauses and resumes have the resource type `channel`:

```bash
better-update audit-logs list --limit 50
better-update audit-logs list --resource-type update,channel --from 2026-05-01 --to 2026-05-07
```

## Related

- Routing model and channel management → `channels-and-branches.md`
- Staged delivery and instant revert → `rollouts-and-rollbacks.md`
- Server-side env vars injected at publish → `environments.md`
