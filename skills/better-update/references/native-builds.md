# Native builds, store submission, and fingerprints

OTA updates only work when the native binary on the device matches. When you change native code (a
new dep, a config-plugin update, a runtime-version bump), you need a new build. Command groups:

- **`build`** (singular) — runs a native build on the local machine and (optionally) uploads it.
- **`builds`** (plural) — manages already-uploaded build records (list/get/download/run/install/resign).
- **`submit`** — uploads a build to App Store Connect / Google Play.
- **`fingerprint`** — verifies runtime compatibility between a build and an update.

Signing material (keystores, certs, profiles, APNs/ASC keys) and the E2E vault live in
`references/credentials.md`. Apple device UDID registration (for ad-hoc/development) is in
`references/access-control.md`.

## `build` — local native build

```bash
better-update build                          # platform auto-detected from app.json
better-update build --platform ios --profile production
better-update build --platform all           # ios + android in parallel ([ios]/[android]-tagged output)
```

What it does:

1. Stages the project into a temp dir and installs deps there (frozen to the lockfile).
2. Downloads the platform credentials from the server (so they don't live on every dev machine).
   The resolved Apple team / upload keystore must be **bound to the project** (for everyone, org
   admins included) — the error tells you to bind first; see `references/access-control.md` and
   `credentials bindings` in `references/credentials.md`.
3. Resolves a **build strategy** from the detected project type (see below) — for Expo that means
   `expo prebuild --platform <ios|android>` (which installs CocoaPods itself on iOS); for other types
   it skips prebuild and uses the native sources / your custom command as-is.
4. iOS: `xcodebuild archive` + `xcodebuild exportArchive`. Android: `./gradlew :app:<assembleRelease|bundleRelease|…>`. A `custom` profile runs your own command instead.
5. Optionally uploads the resulting `.ipa` / `.apk` / `.aab` to the server (and optionally submits).

### Project types & custom build commands

The build pipeline is **not Expo-only**. The CLI auto-detects the project type from filesystem
markers and picks a per-platform strategy; you can also override the command entirely:

| Project type | Detected by                                 | Build strategy                             |
| ------------ | ------------------------------------------- | ------------------------------------------ |
| `expo`       | `expo` dep / `app.json` with `expo` key     | `expo prebuild` → `xcodebuild` / `gradlew` |
| `bare`       | committed `ios/` + `android/` (no prebuild) | `xcodebuild` / `gradlew` directly          |
| `kmp`        | Kotlin/Compose Multiplatform markers        | `gradlew` (+ Xcode for the iOS app)        |
| `native`     | pure native Android (Gradle) / iOS (Xcode)  | `gradlew` / `xcodebuild` directly          |
| `custom`     | a `custom` block in the `eas.json` profile  | your shell command, full escape hatch      |

For any project — or to override a single platform on any of the above — add a `custom` block to the
build profile in `eas.json`:

```json
{
  "build": {
    "production": {
      "custom": {
        "ios": {
          "command": "xcodebuild -scheme MyApp -configuration Release archive …",
          "cwd": "ios",
          "env": { "CUSTOM_VAR": "value" },
          "artifactPath": "build/MyApp.ipa"
        },
        "android": {
          "command": "./gradlew :app:assembleRelease",
          "artifactPath": "app/build/outputs/apk/release/app-release.apk"
        }
      }
    }
  }
}
```

- **`command`** (required) — the shell command to run. It sees all the `BETTER_UPDATE_BUILD*` env vars.
- **`cwd`** (optional) — working directory, relative to the project root.
- **`env`** (optional) — extra environment variables injected into the command.
- **`artifactPath`** (optional) — where the built `.ipa`/`.apk`/`.aab` lands (relative to `cwd` or
  project root), so the CLI can pick it up for upload/submit. A literal path or a real glob (`*`, `**`,
  `{a,b}`); the newest match **written by this build** is used, and `**` skips `node_modules` and
  dot-directories. A command that copies the file with its old timestamp must `touch` it afterwards.

An iOS custom command that needs signing material finds it in `BETTER_UPDATE_IOS_P12_PATH`,
`BETTER_UPDATE_IOS_P12_PASSWORD` and `BETTER_UPDATE_IOS_PROVISIONING_PROFILES`. They are unset for
simulator and `withoutCredentials` profiles.

Everything downstream — credential vault, env vars, upload, submit, fingerprints, OTA — works the same
regardless of project type. OTA JS updates still require an Expo-compatible runtime; native builds,
credentials, and store submission have no such requirement.

### OTA on a non-Expo project type

A `bare` / `native` / `kmp` / `custom` project can still ship `expo-updates` — committing `ios/` +
`android/` precisely so `expo prebuild` never overwrites them is a normal setup. The project type
decides **how the binary is produced**; it does not decide whether the project does OTA. That answer
comes from `expo-updates` being a dependency.

When it is, two things happen on every build, on every strategy:

- **The `channel` is baked into the binary** — merged into `expo-channel-name` inside
  `AndroidManifest.xml` / `Expo.plist`, whether those files were generated by prebuild or committed
  to the repo. A binary without it silently reads the server's **default** channel, so your update
  publishes fine and reaches nobody.
- **The `runtimeVersion` is read from the Expo config** and recorded on the build, which is what
  `builds compatibility-matrix` needs to tell you whether an update can reach the field.

> **A profile with `expo-updates` installed must declare a `channel`.** The build **fails** without
> one rather than producing a binary pinned to the default channel. This is a hard error, not a
> warning — the failure it replaces was invisible until you unpacked the APK.

Set it per profile in `eas.json`:

```json
{
  "projectType": "bare",
  "build": {
    "production": { "channel": "production", "environment": "production" },
    "staging": { "channel": "staging", "environment": "preview" }
  }
}
```

**Where the channel is written.** Injection looks for `android/<profile module>/src/main/`, then
`android/app/src/main/`, then the Kotlin-Multiplatform and root-module layouts; on iOS it prefers
`ios/<target>/Supporting/Expo.plist` across every target before falling back to
`ios/<target>/Expo.plist`, so a multi-target project does not get the channel baked into an app clip.
A `custom` block's `cwd` is honoured, and an explicit `workspace` / `project` in the iOS profile wins
over both — so a build pointing at a sub-project writes into the tree it actually builds.

If **no** manifest or plist is reachable, the build **warns loudly and continues**. The layout of a
committed or custom tree is not something this tool can know, so an unreachable target means "not
injectable from here", not "misconfigured" — but the warning names the channel, says the binary will
fall back to the server's default, and tells you what to do about it. A command that regenerates the
native project itself (`expo prebuild`, codegen) overwrites the injection and owns the channel from
that point on.

Outside Expo, the `appVersion` and `nativeVersion` runtime policies need a literal version in the native
files or in `eas.json`; one that Gradle or Xcode computes cannot be read.

The `runtimeVersion` side is **best-effort**: no Expo config, an unreadable one, or one that declares
no `runtimeVersion` all leave the field empty and print a warning at most — a project that does not
publish OTA never gets a red build over bookkeeping.

**`updates.url` is not rewritten** (EAS does not rewrite it either). The binary fetches updates from
whatever the Expo config says, so an Expo build that ships `expo-updates` **warns** when
`updates.url` is missing or is not this project's manifest URL (`<server>/manifest/<projectId>`),
e.g. still `https://u.expo.dev/…` after a move from EAS. Fix it with `better-update update configure
--force` (a dynamic `app.config.ts` gets the fields to paste; a pinned `runtimeVersion` stays unless
`--runtime-policy` is passed). Ignore the warning only if that URL
is a proxy in front of the server.

### How eas.json build profiles map

The CLI reads `eas.json` the way EAS does:

- **Every profile that is not desktop-only builds both iOS and Android**, and `distribution`
  defaults to `store`: with no `distribution` and no `developmentClient` that means iOS `app-store`
  and Android `.aab` (`play-store`). So a profile with only `ios.simulator: true` or only
  `autoIncrement` builds with `--platform ios|android`, and `--platform all` builds both even when
  the profile names one. `internal` / `developmentClient` still mean ad-hoc / development and APK.
  A desktop-only profile (`macos`, `windows`, `linux`) has no mobile sections.
- **A profile with no `environment` pulls the one EAS would** (after `extends`): `production` for a
  `store` build (the default), else `development` for a `developmentClient` profile, else `preview`.
  The build prints `Resolved "<env>" environment for build profile "<name>"`. Only the shared
  `distribution` counts, not `ios.distribution`. Set `environment` to pick another one.
- Without `--platform`, a non-Expo project builds the platforms the profile names (an `ios` /
  `android` section, `distribution`, `developmentClient`), intersected with the native dirs present.
- `builds upload` records an `.apk` as APK and an `.aab` as AAB whatever the profile says.
- **`android.buildType: "apk" | "app-bundle"`** (EAS's field) selects the artifact like `format`
  does; an explicit `format` wins. `buildType: "debug" | "release"` is the Gradle variant.
- A flavor with its own `applicationId` or `applicationIdSuffix` needs `android.applicationId` in the
  profile. `android.module` also decides where version overrides and the application id are read and written.
- An eas.json Android version of a non-Expo project replaces the literal in the module's `defaultConfig`, or is
  written to the react-native-config key that sets it. A computed version is left alone. A product flavor with
  its own `versionCode` / `versionName` wins over `defaultConfig`, and so does a line that sets
  `defaultConfig.versionCode` again after the block. The CLI warns in these cases, and the build
  record still shows the eas.json value. `ext.versionCode` is a property of its own, never the app version.
- A non-Expo project with `react-native-config` gets the environment's variables written to its staged `.env`.
  That file is read line by line, so a variable whose value has a line break inside is left out, and the build
  log names it. A key the file defines more than once is left with one definition. The build fails if `.env`
  cannot be written.
- On iOS the **scheme** decides which targets are signed. The project directory is that of `ios.project`;
  with only `ios.workspace` it is the workspace's own directory if it holds an `.xcodeproj`, else `ios/`.
  `pod install` runs next to the workspace if there is a Podfile, else next to the project.
  A bundle id that holds a build variable, such as `com.example.$(TARGET_NAME)`, is resolved with
  `xcodebuild -showBuildSettings`.
- `autoIncrement` and `update configure` rewrite `app.json` as plain JSON. Comments in it are lost, with a warning.
- Booleans and numbers in a profile's `env` become strings (`true` is `"true"`). Quote a number whose digits
  matter: `2.0` arrives as `"2"`, and one too large to be read exactly is left out with a warning.
- Settings that only make sense on an EAS worker are **ignored with a warning**, listed per field:
  `node`, `bun`, `yarn`, `pnpm`, `corepack` (the build uses the tools installed on the machine),
  `image`, `resourceClass`, any other key the CLI does not read at the profile level or in its
  `ios` / `android` sections, and `cli.appVersionSource: "remote"` (versions always come from the
  local app config). Unknown keys inside `macos` / `windows` / `linux` are not checked.
- A field the CLI does read but whose **value it does not accept** (a misspelled `distribution`, a string where
  a boolean goes) is ignored too, in every section. The same warning names it with the allowed values.

### Android App Bundle → universal APK (device installs)

A `play-store` profile produces an `.aab`. Google Play takes it; a phone cannot install one. So for
every `aab` build the CLI **also assembles a universal APK** in the same Gradle run
(`bundleRelease assembleRelease` share every compile/dex/resource task — one extra packaging step,
not a second build), signed with the **same upload key**, and attaches it to the uploaded build.
The dashboard's **Install** button / QR, `builds run` and `builds download --apk` then use that
APK; **Download** still hands out the `.aab` for Play.

- Opt out per profile with `"android": { "universalApk": false }` in `eas.json`.
- Custom-command builds and profiles pinning an explicit `gradleTask` cannot ride along on Gradle:
  the CLI converts the produced `.aab` with **bundletool** instead (`brew install bundletool`, or
  set `BUNDLETOOL_JAR` to the release jar). No bundletool → the build still succeeds, with a
  warning and no APK.
- Attaching is best-effort: the `.aab` is the deliverable, an APK failure only warns. The build
  summary's `Universal APK` line says `attached` / `none` / `upload failed`.
- With Gradle ABI splits the CLI takes the universal APK, or converts the bundle with bundletool when
  there is none. An `apk` profile that produces only splits uploads the `arm64-v8a` one with a warning: set
  `universalApk true` in the Gradle `splits` block.
- `--output <path>` also copies the APK beside the bundle as `<name>.universal.apk`.
- The APK is signed with the **upload** key. If Play App Signing re-signs your releases, a device
  that installed the app from Play holds a different signature — uninstall it before installing the
  APK, or it will refuse the "update".
- Builds uploaded by an older CLI have no APK: the dashboard says so and the fix is to rebuild.

### Flags

| Flag                                | Default      | Notes                                                                                                                                                           |
| ----------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--platform <ios\|android\|all>`    | auto         | **Optional** — auto-detected when omitted; `all` builds both in parallel (not with `--json`/`--output`).                                                        |
| `--profile <name>`                  | `production` | Build profile (matches `eas.json` profile names).                                                                                                               |
| `--message <text>`                  | —            | Free-form description, stored on the build record.                                                                                                              |
| `--no-upload`                       | off          | Upload is on by default; `--no-upload` for a dry run.                                                                                                           |
| `--output <path>`                   | —            | Copy the built artifact to this local path.                                                                                                                     |
| `--raw-output`                      | off          | Stream raw Gradle/Xcode output instead of the formatted spinner.                                                                                                |
| `--clear-cache`                     | off          | Build without cached state: clears Metro's cache and skips Gradle's build cache for this run.                                                                   |
| `--no-doctor`                       | off          | Skip the warning-only `expo-doctor` check (Expo builds). Same as `BETTER_UPDATE_BUILD_DISABLE_EXPO_DOCTOR_STEP=1`.                                              |
| `--freeze-credentials`              | off          | Fail fast if credentials are missing instead of prompting (CI). A stale (roster-changed) profile still regenerates headless when the Apple team has an ASC key. |
| `--allow-dirty`                     | off          | Proceed even with uncommitted changes, or when git cannot tell.                                                                                                 |
| `--auto-submit`, `-s`               | off          | After upload, submit using the `eas.json` submit profile of the same name.                                                                                      |
| `--auto-submit-with-profile <name>` | —            | After upload, submit using a specific submit profile.                                                                                                           |
| `--what-to-test <text>`             | —            | iOS-only TestFlight changelog when auto-submitting.                                                                                                             |

`--auto-submit` checks the submit profile before the build starts (Google Play needs a profile that builds
an `.aab`, App Store Connect an `app-store` device build). With `--json` the outcome is the `autoSubmit`
key of the build's result. A skipped submit warns and still exits 0; a failed one exits non-zero, although
the build is stored. Details: `references/cli.md#build`.

### Scaffold build profiles

```bash
better-update build configure [--force]
```

Creates or tops up `eas.json` with default development/preview/production profiles. Without `--force`
it only adds missing default profiles (preserving your keys); `--force` overwrites with the template.

### Lifecycle hooks (EAS-compatible)

The same npm-script hooks EAS Build supports run at the same points, so existing scripts work
unchanged: `eas-build-pre-install`, `eas-build-post-install`, `eas-build-on-success`,
`eas-build-on-error`, `eas-build-on-complete` (the last sees `EAS_BUILD_STATUS` /
`BETTER_UPDATE_BUILD_STATUS` = `finished` or `errored`).

Build subprocesses (including dynamic `app.config.ts`) also see `BETTER_UPDATE_BUILD=1`,
`BETTER_UPDATE_BUILD_PLATFORM`, `BETTER_UPDATE_BUILD_PROFILE`, `BETTER_UPDATE_BUILD_PROJECT_ID`,
`BETTER_UPDATE_BUILD_RUNNER=cli`, `BETTER_UPDATE_BUILD_GIT_COMMIT_HASH`,
`BETTER_UPDATE_BUILD_WORKINGDIR`, and the platform version pair
(`BETTER_UPDATE_BUILD_IOS_APP_VERSION`/`_IOS_BUILD_NUMBER` or
`BETTER_UPDATE_BUILD_ANDROID_VERSION_NAME`/`_ANDROID_VERSION_CODE`). With the `fingerprint` runtime policy,
do not read these or the `EAS_BUILD_*` ones below in the app config: `update publish` does not have them, so
its hash never matches the build's.

The same values are set under the names `eas build --local` uses — `EAS_BUILD=1`,
`EAS_BUILD_PLATFORM`, `EAS_BUILD_PROFILE`, `EAS_BUILD_GIT_COMMIT_HASH`, `EAS_BUILD_WORKINGDIR` and
the `EAS_BUILD_IOS_*` / `EAS_BUILD_ANDROID_*` version pair — so an app config that validates its env
only when `EAS_BUILD` is set does so here too. `EAS_BUILD_RUNNER` and `EAS_BUILD_PROJECT_ID` (an Expo
project id) are not set. A value you set yourself (profile `env`, remote env var) wins; set
`"EAS_BUILD": ""` in the profile `env` to opt out.

### Staging, install and build-time switches

Every iOS/Android build runs in a fresh copy of the project (or of its monorepo workspace root) in a
temp dir, so the checkout is never touched. The copy honours `.easignore`, or else every
`.gitignore`, and always skips `node_modules`, `.git` and native build outputs. Files are cloned
copy-on-write where the filesystem supports it (APFS, btrfs, XFS). The CLI then runs a frozen
install there and commits the staged tree once, so `expo prebuild` sees a clean git tree.

Before the native build, an Expo build runs `expo-doctor`, which only warns (30s timeout). A
`fingerprint` runtime-version policy runs `@expo/fingerprint` once per platform; the same hash is
recorded on the build.

Set these in the shell or in the profile's `env` block in `eas.json`:

| Variable                                         | Effect                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BETTER_UPDATE_BUILD_DISABLE_EXPO_DOCTOR_STEP=1` | Skip `expo-doctor` (same as `--no-doctor`). EAS's `EAS_BUILD_DISABLE_EXPO_DOCTOR_STEP` works too.                                                                                                                                                                                                                                           |
| `BETTER_UPDATE_INSTALL_SCOPE=app`                | pnpm monorepos: install only the app and its workspace dependencies (`pnpm install --filter <app>...`) instead of every workspace project. Has no effect when the app is the workspace root. Opt-in: a root `postinstall` or a root-only devDependency no longer runs or installs. Other package managers ignore it with a warning.         |
| `BETTER_UPDATE_INSTALL_SCOPE=none`               | Skip the staged dependency install entirely, with any package manager. Use it for a custom command that installs its own dependencies, for example inside a container. Staging, hooks, fingerprint and upload still run.                                                                                                                    |
| `BETTER_UPDATE_INSTALL_FILTER="<selectors>"`     | pnpm monorepos: space-separated `--filter` selectors passed to the staged install as written, e.g. `"!@example/mobile"` to install everything except the mobile app. Combined with `INSTALL_SCOPE=app` when both are set. Other package managers ignore it with a warning.                                                                  |
| `BETTER_UPDATE_NO_FROZEN_LOCKFILE=1`             | Install without `--frozen-lockfile` / `npm ci` (mirrors `EAS_NO_FROZEN_LOCKFILE`).                                                                                                                                                                                                                                                          |
| `BETTER_UPDATE_XCODE_INDEX_STORE=1`              | Keep Xcode index-while-building on. By default iOS and macOS builds pass `COMPILER_INDEX_STORE_ENABLE=NO`, because nothing reads the index in a CI build and writing it slows compiles, Swift most.                                                                                                                                         |
| `BETTER_UPDATE_BUILD_DIR=<path>`                 | Build in `<path>/better-update-<platform>` instead of a random temp dir, so every path a compile sees is the same each run (see "ccache" below). The dir is locked, emptied before the build and removed after it. It must be outside the project; a dir in use by another live build fails fast. Applies to iOS, Android and macOS builds. |

Gradle runs whatever task the profile asks for: `android.gradleTask` (a single task; a bare name
runs in `android.module`, default `app`) wins. Otherwise `android.gradleCommand`, EAS's field, is
passed to `./gradlew` as written (for example `":app:bundleRelease"`). Otherwise the task comes
from `format` / `flavor` / `buildType`. Gradle settings such as `org.gradle.caching` belong in
`~/.gradle/gradle.properties`, which the build reads as usual.

#### ccache on iOS

ccache keys each compile on its command line, which holds absolute paths. Two of those change on
every run by default: the random staging dir, and the DerivedData folder, whose name Xcode hashes
from the workspace path. iOS and macOS store archives always pass `-derivedDataPath` inside the build
dir. To make the rest repeat, set `BETTER_UPDATE_BUILD_DIR` to a fixed path outside the checkout,
for example `$RUNNER_TEMP/bu-build` on a self-hosted runner. Then point `CCACHE_BASEDIR` at a parent
of that dir, keep `CCACHE_DIR` on persistent storage, and give each concurrent build its own
`BETTER_UPDATE_BUILD_DIR`.

With `ios.ccacheEnabled` (Expo's `expo-build-properties`), React Native's `ccache-clang.sh` runs
`$CCACHE_BINARY`. CocoaPods sets that only as an Xcode build setting, which Xcode does not export to
the compiler's environment. Without `CCACHE_BINARY=ccache` in the build's environment, compiles
silently run plain clang. Export it in CI or set it in the profile's `env`.

## `builds` — server-side build records

```bash
better-update builds list [--platform <ios|android|macos>] [--profile <name>] [--runtime-version <v>] \
                          [--distribution <app-store|ad-hoc|development|enterprise|simulator|play-store|direct|developer-id>] \
                          [--sort <createdAt|platform|distribution|runtimeVersion|appVersion>] [--limit <n>=10]
better-update builds get <id>
better-update builds download <id> [--output <path>]          # download artifact; default ./<id>.<ext>
better-update builds download-symbols <id> [--type <t>] [--output <dir>]  # download stored debug symbols
better-update builds run [<id>] [--latest --platform <ios|android|macos>] [--simulator <name|udid>] \
                         [--device-id <udid>] [--device] [--emulator <serial>] [--package <name>]
better-update builds delete <id>
better-update builds install-link <id>
better-update builds compatibility-matrix
better-update builds upload <artifact-path> --platform <ios|android> [--profile <name>=production] [--message <text>]
better-update builds resign --build <id> [--profile-id <id>] [--cert-id <id>]
```

- `builds list --sort` accepts a `-` prefix for descending (`-createdAt`).
- `builds download-symbols` fetches the crash-symbolication files captured at build time. Types:
  `dsym` (iOS debug symbols, zipped), `js-sourcemap` (sourcemap of the JS bundle embedded in the
  binary), `proguard-mapping` (Android R8 `mapping.txt`), `native-symbols` (Android NDK
  `native-debug-symbols.zip`). Without `--type` all stored types are downloaded as
  `<build-id>-<type>.<ext>` into `--output` (default: current directory). Capture is automatic and
  best-effort during `build` — a missing symbol file never fails a build; what was stored is shown
  in the build summary (`Debug artifacts:` line) and on the dashboard build detail page. If the
  build profile env sets `SOURCEMAP_FILE` (e.g. for a Sentry upload phase), the CLI respects it and
  captures the embedded-bundle sourcemap from that path instead of overriding it.
- `builds run` downloads the artifact and installs + launches it on a simulator/emulator or a real
  device. With no `<id>`, pass `--latest --platform <p>`; that needs a linked project, a build id does not.
  `--device` forces a real-device iOS install, and `--device-id` implies it. `--simulator` boots a
  simulator that is not running. On a Mac, the app or package of a macOS build opens from a temp directory
  that is kept.
  For an `.aab` build it installs the attached universal APK (see above); an `.aab` uploaded
  without one cannot be run.
- `builds download --apk` fetches the universal APK of an `.aab` build (`./<id>.universal.apk`)
  instead of the bundle.
- `builds install-link` returns `artifactUrl` (always the primary artifact), `installUrl` — what a
  device opens: an `itms-services://` manifest on iOS, the universal APK for an `.aab` build, the
  APK itself for an `apk` build, `null` when nothing is installable — and an `expires` timestamp.
  `--json` still carries the old label keys (`Artifact URL`, `Install URL`, `Expires`) until the next minor
  release; read the camelCase ones.
  Send to QA for ad-hoc installs; the signed URL expires.
- `builds compatibility-matrix` answers "if I publish to channel X today, will any device receive
  it?" — prints runtime-version coverage per channel and flags gaps. Run before a publish if unsure.
- `builds resign` prints step-by-step instructions (fastlane sigh / codesign) for re-signing an iOS
  build locally with a new provisioning profile — for iOS builds the CLI does not drive codesign
  itself, so it downloads the profile/cert to a tmp path and gives you the commands plus a
  re-upload path (iOS only; the build id is the `--build` flag, not a positional). Take the signing
  identity's SHA-1 from `security find-identity -v -p codesigning`, as the instructions say; `--cert-id` only names
  the certificate's Apple team. For **macOS**
  apps, signing IS driven by the CLI — see the section below.
- `submit --id` refuses a build of another platform (a macOS DMG never goes to a store).

## macOS Developer ID builds, signing & notarization

For apps distributed **outside** the Mac App Store. One-time: put a **Developer ID Application**
certificate in the vault (only the Account Holder can create one):

```bash
better-update credentials generate distribution-certificate --type developer-id
# …or upload one you already exported from Keychain Access (any macOS certificate kind)
better-update credentials upload --platform macos --type macos-certificate \
  --name "Developer ID Application" --file ./DeveloperID.p12 --password "..."
```

### `build --platform macos` — build, sign, package, notarize, upload

Driven by a `macos` section in the eas.json build profile (a better-update extension; nothing in
it applies to iOS/Android, and the shared `distribution` shorthand never implies it):

```jsonc
"desktop": {
  "macos": {
    "artifact": "dmg",              // dmg (default) | zip (Sparkle/Squirrel) | pkg | tar.gz (Tauri updater)
    "notarize": true,               // default; Gatekeeper blocks an unnotarized download
    "notarizeTimeout": "45m",       // stop waiting; the build uploads as "pending with Apple"
    "ascApiKeyId": "<vault key id>",// else: the one stored key of the cert's team, else a picker
    "certificateId": "<vault cert id>",          // Developer ID Application; needed in CI when several are stored
    "installerCertificateId": "<vault cert id>", // Developer ID Installer, for "pkg"
    "universal": true,              // ARCHS="arm64 x86_64" (Xcode 27 drops Intel at macOS 27+)
    "workspace": "macos/App.xcworkspace", "scheme": "App-macOS", "buildConfiguration": "Release",
    "entitlements": "macos/App.entitlements"   // only when the CLI (re-)signs the outer app
  }
}
```

- **Xcode projects** (AppKit/SwiftUI at the root, react-native-macos / Flutter under `macos/`):
  `xcodebuild archive -destination generic/platform=macOS` with the vault identity forced onto
  every target (manual signing, `ENABLE_HARDENED_RUNTIME=YES`), then `-exportArchive` with
  `method=developer-id`. Targets claim no profile unless their entitlements need one (below). A "Generic Xcode Archive" (a framework/tool target
  with `SKIP_INSTALL=NO`) cannot be exported; the CLI warns and signs the archived app itself.
  `pod install` runs when `macos/Podfile` exists; dSYMs upload with the build.
- **Custom commands** (Tauri, Electron, Compose, Flutter CLI, anything): `custom.macos` with
  `command` + `artifactPath` (a `.app`, or a `.dmg`/`.zip`/`.pkg` the tool packaged). The command
  sees the identity in every toolchain's own variables — `BETTER_UPDATE_MACOS_SIGNING_IDENTITY`
  (SHA-1) / `_SIGNING_IDENTITY_NAME` / `_KEYCHAIN` / `_P12_PATH` / `_P12_PASSWORD` / `_TEAM_ID`,
  Tauri `APPLE_SIGNING_IDENTITY`, electron-builder `CSC_KEYCHAIN` + `CSC_NAME`, Flutter
  `FLUTTER_XCODE_*`, Compose `ORG_GRADLE_PROJECT_compose.desktop.mac.*`. No notary credentials
  are exposed: the CLI notarizes the final container once.
- **Tauri**: point `artifactPath` at the `.app` and set `"macos.artifact": "tar.gz"` — the CLI
  re-signs if needed, notarizes, staples and archives it as the `.app.tar.gz` the updater installs
  (a `.app.tar.gz` Tauri made is unpacked and finished the same way; its `.sig` is not used —
  `macos release` signs the stored bytes). Leave `createUpdaterArtifacts` off. The build records
  `plugins.updater.pubkey` from `src-tauri/tauri.conf.json` (`tauri.macos.conf.json` first) so a
  release signed with another key is refused. Tauri's CLI reads `CI` as `true`/`false`: set
  `"env": { "CI": "true" }` on the custom command when the shell exports `CI=1`.
  ```jsonc
  "custom": { "macos": { "command": "bun tauri build --bundles app", "cwd": "src-tauri",
                         "artifactPath": "target/release/bundle/macos/*.app" } }
  ```
- After the build, every app is **audited** (Developer ID authority + team, hardened runtime on
  executables, secure timestamp, no `get-task-allow`, restricted entitlements need a profile).
  An app that fails is **re-signed** by the CLI (inside-out, entitlements preserved) and
  re-audited; a container a tool packaged is opened and audited in place (re-signing it would
  mean repackaging, so point `artifactPath` at the `.app` instead). An unsigned tool-made DMG is
  signed; an already-stapled container is not notarized twice.
- Notarization waits for Apple's verdict (a new certificate's first submissions can take hours).
  With `notarizeTimeout`, an unfinished submission does not fail the build: it uploads, the build
  records `pending`, and `macos notarize <file> --submission-id <id>` resumes and staples later. It
  staples a `.dmg`, a `.pkg` or the unpacked `.app` only: unpack a zip or tar.gz first.
- An expired certificate is never used; naming one is an error.
- Recorded on the build: platform `macos`, distribution `developer-id`, version/build number and
  bundle id read from the built app, and `metadata.macos` (minimum macOS, architectures, team,
  notarization state) — shown by `builds get` and the dashboard. `builds run <id>` on a Mac
  mounts/unzips the container and opens the app (a `.pkg` opens in Installer).

### Developer ID provisioning profiles

Most Developer ID apps need no profile. One that claims an entitlement Apple must authorize —
iCloud, push, associated domains, keychain sharing, App Groups with a team prefix, … (anything not
`com.apple.security.*`) — is killed at launch without a `MAC_APP_DIRECT` profile embedded as
`Contents/embedded.provisionprofile`. The build handles it with no configuration:

- Before archiving it reads each target's bundle id + `CODE_SIGN_ENTITLEMENTS` from the scheme. For
  a target that needs a profile it uses the stored `DEVELOPER_ID` profile for that bundle id +
  certificate (valid > 7 days, granting every claimed entitlement), else creates one on Apple with
  the build's ASC API key (`macos.ascApiKeyId`, else the notary key) and stores it. The App ID is
  registered if Apple does not know it.
- The profile is installed for the build only and selected per target in the staged project; the
  export (or the CLI signer) embeds it and adds `com.apple.application-identifier` +
  `com.apple.developer.team-identifier` to the signature.
- If even a fresh profile lacks an entitlement, the App ID lacks the capability — the build stops
  and names it: `better-update credentials capability enable --identifier <bundleId> --capability
  ASSOCIATED_DOMAINS` (or the portal), then build again.
- Custom-command and re-signed apps get the same treatment from the post-build audit.
- Profiles show up in `credentials list --type provisioning-profile` as `DEVELOPER_ID`. Sign in
  with Apple, Game Center and In-App Purchase are not available to Developer ID apps.

### Signing or notarizing an existing app

```bash
# Sign (ephemeral keychain, inside-out nested signing, hardened runtime + timestamp)
better-update macos sign ./dist/MyApp.app [--entitlements ./entitlements.plist] [--notarize]

# Package a signed app as a signed DMG / zip / pkg, then notarize + staple the container
better-update macos package ./dist/MyApp.app --format dmg [--output ./MyApp.dmg]

# Notarize + staple an already-signed artifact (.app auto-zipped; .dmg/.pkg/.zip as-is)
better-update macos notarize ./dist/MyApp.dmg [--asc-key-id <id>] [--timeout 30m]
better-update macos notarize ./dist/MyApp.dmg --submission-id <id>   # resume a timed-out one
```

Notary auth follows the same precedence as `submit`: ASC API key (vault-stored, `.p8` staged in a
private temp dir) over Apple ID + app-specific password (`--apple-id` + `--team-id`, password from
`EXPO_APPLE_APP_SPECIFIC_PASSWORD`). Rejections print Apple's issues grouped per file; acceptance
staples and validates the ticket. Full flag reference: `references/cli.md#macos`.

### Auto-update feeds — Sparkle, electron-updater & Tauri

A macOS build reaches installed apps only once **released** to a feed channel. The server renders
the feeds from releases; the CLI hashes and EdDSA-signs the stored artifact locally, so the Sparkle
private key never leaves the machine.

```bash
better-update macos release create [<buildId>…]         # default: the newest version's unreleased builds
  [--channel latest] [--notes "…" | --notes-file CHANGES.md] [--critical] [--rollout 20] \
  [--phased-rollout-hours 24] [--sparkle-key-file ./sparkle_private_key] [--maximum-deltas 3] \
  [--environment production] [--file ./MyApp.dmg]
better-update macos release list [--channel <name>]     # + the feed URLs
better-update macos release rollout <releaseId> [--percentage 50] [--phased-rollout-hours 0]
better-update macos release halt|resume|delete <releaseId>
```

| Feed (public, no auth)                                  | For                                 |
| ------------------------------------------------------- | ----------------------------------- |
| `<server>/feeds/<projectId>/macos/appcast.xml`          | Sparkle 2 `SUFeedURL`               |
| `<server>/feeds/<projectId>/macos/<channel>-mac.yml`    | electron-updater `generic` provider |
| `<server>/feeds/<projectId>/macos/<channel>-tauri.json` | Tauri updater `endpoints` (static)  |
| `…/<channel>-tauri.json?arch={{arch}}`                  | Tauri updater (dynamic, per arch)   |

- **Channels**: `latest` is the default — untagged in the appcast (every Sparkle client) and
  `latest-mac.yml`. Any other name (`beta`, …) is opt-in: `sparkle:channel` (the app returns it from
  `allowedChannels(for:)`) / `<name>-mac.yml` (electron-updater `channel: "<name>"`). Re-releasing a
  build to the same channel replaces it and resumes it if halted.
- **Default of `release create`**: the builds of the newest version not yet on the channel. Of builds
  rebuilt for the same format and architecture (for a deb, also the same package name) only the newest.
- **Sparkle key**: `generate_keys -x <file>` exports it (32-byte seed; the 96-byte pre-2.0 format
  works too). Looked up as `--sparkle-key-file` › `$SPARKLE_PRIVATE_KEY` › `SPARKLE_PRIVATE_KEY` in
  the `--environment`'s variables. `build --platform macos` records the app's `SUPublicEDKey`, and
  `release create` **refuses** to publish unsigned or with a key that does not match it (the app
  would reject the update). Without a key and without `SUPublicEDKey` it warns and publishes
  unsigned (fine for electron-updater).
- **Tauri**: a `tar.gz` build is signed at release with the Tauri updater key —
  `--tauri-key-file` › `$TAURI_SIGNING_PRIVATE_KEY` (the key or a path to it, as Tauri reads it) ›
  the `--environment`'s `TAURI_SIGNING_PRIVATE_KEY`; password `$TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
  (empty when unset). The signature binds the app version, so `requireSignedVersion: true` works.
  `<channel>-tauri.json` serves the newest signed semver release: the static form with a
  `darwin-aarch64` / `darwin-x86_64` entry per architecture released at that version (a universal
  build fills both), or — with `?arch={{arch}}` in the endpoint — the dynamic form for that Mac;
  204 means no update. Percentage rollout reads `installId` from the query or an `X-Install-Id`
  header (`check({ headers })` in JS, `.header()` on the Rust `updater_builder()`).
- **Formats**: the appcast lists dmg/zip/pkg/tar.gz releases; electron-updater (Squirrel.Mac) only takes a
  **zip**, so `<channel>-mac.yml` serves the newest zip version of the channel (404 otherwise) —
  build with `"artifact": "zip"` for Electron apps.
- **Differential updates (electron-updater)**: `release create` cuts every zip into a blockmap
  (content-defined chunks) and uploads it; the feed serves it as `<file>.blockmap`, finds the
  running version's blockmap from the URL electron-updater derives (the new URL with the old
  version), and answers range requests itself (`multipart/byteranges`). An app that already holds
  the previous update's zip downloads only the changed chunks — nothing to configure. The first
  update after a fresh install is always a full download (electron-updater has no cached zip yet).
  Releases created by an older CLI carry no blockmap and fall back to full downloads.
- **Sparkle deltas**: releasing a Sparkle-signed zip, tar.gz or dmg on macOS also makes binary
  deltas from the newest older Sparkle-signed releases (any channel, one per `CFBundleVersion`,
  `--maximum-deltas` of them, default 3, `0` for none), the way `generate_appcast` does:
  Sparkle's `BinaryDelta` (downloaded once into `~/.better-update/tools`, SHA-256-pinned) in the
  format the old app's embedded Sparkle applies (4 from Sparkle 2.7, 3 from 2.1, else 2), kept only
  under ⅞ of the archive, signed with the same key. The appcast lists them in `<sparkle:deltas>`
  (`deltaFrom`, the old framework's executable size and locales); a client on that version
  downloads the delta and falls back to the archive if it cannot apply it. A delta belongs to the
  build, so re-releasing it reuses its deltas. On Linux/Windows hosts the release ships without
  deltas (warning). Deleting a build deletes its deltas.
- **Architectures** (from the build's `metadata.macos.architectures`): an arm64-only build gets
  `sparkle:hardwareRequirements arm64` (Sparkle 2.9+ hides it from Intel Macs) and a `-arm64` file
  name; an Intel-only one `-x64`. electron-updater gives Apple silicon the file named `arm64` and
  Intel the rest, so `<channel>-mac.yml` lists the newest version's arm64-only zip **and** its
  newest other zip when both are released — release per-arch builds of one version side by side,
  or one universal build. Sparkle has no Intel-only marker: prefer universal builds there.
- **Staged rollout**, two kinds:
  - `--rollout N` (percentage). The server decides for Sparkle and Tauri: an item under 100 % is
    listed only for installs whose install id (`installId` query parameter or `X-Install-Id`
    header) hashes into the bucket (Sparkle: a stable per-install UUID via
    `feedParameters(for:)`; without one, only fully rolled-out releases are listed).
    electron-updater stages itself from `stagingPercentage`; a channel file has one for all its
    files, so the architectures and formats of one version share the lowest percentage among them.
  - `--phased-rollout-hours H` (Sparkle only, no app code): `sparkle:phasedRolloutInterval` — each
    client sits in one of 7 random groups, and one more group gets the release every H hours after
    it is published (all of them after 6·H). Critical updates and "Check for Updates…" skip it.
    `release rollout <id> --phased-rollout-hours 0` turns it off.
- **Halt** stops offering a release (Macs that installed it keep it); the previous live release
  becomes the newest item again. `--critical` sets `sparkle:criticalUpdate`; electron-updater channel
  files name the newest critical release's version as `minimumSupportedVersion` once its rollout is at
  100 %, a key the updater passes through for the app to act on. `minimumSystemVersion` comes from the app's
  `LSMinimumSystemVersion`.
- Releasing needs the `developer` role (same as creating a build); deleting needs `maintainer`.
  Released builds are never garbage-collected.

## Windows & Linux builds and update feeds

Windows installers (NSIS `.exe`, `.msi`) and Linux packages (`.AppImage`, `.deb`, `.rpm`) are built
by the app's own toolchain (electron-builder, Tauri, anything) — through the profile's custom
command or elsewhere (a Windows CI runner) — and uploaded as builds, **one build per file**. The
CLI signs nothing Windows- or Linux-native: Authenticode and package signing stay with the
toolchain (it reads its own variables, e.g. electron-builder `CSC_LINK` / `WIN_CSC_LINK`). An
unsigned Windows installer works but SmartScreen warns on first download.

```jsonc
// eas.json build profile
"windows": { "arch": ["x64", "arm64"], "minimumSystemVersion": "10.0.17763",
             "winSparklePublicKey": "<base64>" },        // all optional
"linux": {},                                             // all optional
"custom": {
  "windows": { "command": "bunx electron-builder --win nsis msi", "artifactPath": "dist/*.{exe,msi}" },
  "linux":   { "command": "bunx tauri build", "cwd": "src-tauri",
               "artifactPath": "target/release/bundle/**/*.{AppImage,deb,rpm}" }
}
```

```bash
better-update build --platform windows|linux [--profile <name>] [--no-upload] [--output <path|dir>]
better-update builds upload --platform windows|linux <file>…   # artifacts built elsewhere
```

- **`build --platform windows|linux`** runs `custom.<platform>.command` in the staged project
  (`sh -c`; `cmd /c` on Windows) with the profile env, then uploads **every** file `artifactPath`
  matches (a real glob: `*`, `**`, `{a,b}`) that the command wrote. Lifecycle hooks run as for
  other builds. `--output` copies one artifact to the path, several into it as a directory (files with
  the same name keep the subdirectories that tell them apart).
- **Where the CLI runs**: macOS, Linux and Windows x64 (`install.ps1`), so a Windows runner runs
  `build --platform windows` itself. Cross-building on Linux (`electron-builder --win` with Wine,
  Tauri `cargo xwin`) works too, and any OS uploads any platform's files (`builds upload`).
- **What a build records**, first source that knows: the profile's `windows` / `linux` section ›
  the app's config (`src-tauri/tauri.conf.json` with `tauri.<os>.conf.json` over it — productName,
  version, identifier, updater pubkey; else `package.json` / `electron-builder.json` —
  productName, version, `build.appId`) › the file itself. **Architecture** comes from the file:
  the AppImage's ELF header, the deb control `Architecture` (any compression dpkg writes), the rpm
  header `ARCH`, else the name's arch token (`x64`, `amd64`, `x86_64`,
  `arm64`, `aarch64`, `ia32`, `i686`, `armhf`, `armv7l`) — an NSIS installer is a 32-bit stub
  whatever it installs, so Windows uses the name or the profile's `arch` (list both for one
  multi-arch NSIS installer). No architecture means x64. An AppImage's **embedded blockmap**
  (electron-builder appends one) is recorded as `blockMapSize` for differential updates.
- Version and app identifier are required (set `version` / `bundleIdentifier` in the section
  when neither the app config nor the package says). `minimumSystemVersion` (Windows build
  number, `10.0.x`) is what electron-updater compares `os.release()` with.

Release them exactly like macOS builds — same flags, same rollout model:

```bash
better-update windows release create [<buildId>…]   # default: the newest version's unreleased builds, as on macOS
  [--channel latest] [--notes …] [--rollout 20] [--winsparkle-key-file <path>] [--tauri-key-file <path>]   [--environment production] [--file <path>]        # --file only with one build
better-update linux release create [<buildId>…] [--channel …] [--tauri-key-file <path>] …
better-update windows|linux release list|rollout|halt|resume|delete …
```

| Feed (public, no auth)                                                                                        | For                                                                     |
| ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `<server>/feeds/<projectId>/windows/<channel>.yml`                                                            | electron-updater NSIS (`generic` provider)                              |
| `<server>/feeds/<projectId>/linux/<channel>-linux[-arm64].yml`                                                | electron-updater AppImage / deb / rpm                                   |
| `<server>/feeds/<projectId>/windows/appcast.xml?channel=<name>`                                               | WinSparkle (`win_sparkle_set_appcast_url`)                              |
| `<server>/feeds/<projectId>/<platform>/<channel>-tauri.json`                                                  | Tauri updater, static, per OS                                           |
| `<server>/feeds/<projectId>/tauri/<channel>.json?target={{target}}&arch={{arch}}&bundle_type={{bundle_type}}` | Tauri updater, one endpoint for every OS (204 = no update)              |
| `<server>/feeds/<projectId>/<platform>/latest/download?format=&arch=&channel=`                                | 302 to the newest fully rolled-out file — a website's Download button   |
| `<server>/feeds/<projectId>/releases.json?channel=`                                                           | every platform's newest version + files (CORS `*`), for a download page |
| `<server>/feeds/<projectId>/linux/apt` (suite = channel, component `main`; key at `…/apt/key.asc`)            | APT repository of the deb releases, for `apt install` / `apt upgrade`   |

- **electron-updater**: point the `generic` provider at `<server>/feeds/<projectId>/<platform>`
  (+ `channel`). Windows gets NSIS `.exe` files; `release create` computes the installer's
  blockmap so updates download differentially (the server finds the running version's blockmap).
  `<channel>.yml` serves the newest version that has an x64 installer, so an arm64-only release waits for
  its x64 one. An app that drops x64 must halt or delete its last x64 release.
  Linux picks the file by `process.arch` (`-arm64` / `-arm` / `-ia32` channel files) and the
  package type the app was installed as (AppImage, deb, rpm); an AppImage with an embedded
  blockmap updates differentially, deb/rpm download in full.
- **WinSparkle**: EdDSA only (`winsparkle-tool generate-key` writes the same 32-byte seed as
  Sparkle's `generate_keys`). Key: `--winsparkle-key-file` › `$WINSPARKLE_PRIVATE_KEY` › the
  `--environment`'s `WINSPARKLE_PRIVATE_KEY`. With `winSparklePublicKey` in the profile, an
  unsigned or wrongly signed release is refused. One item per version with an enclosure per
  `sparkle:os` (`windows-x64` / `-arm64` / `-x86`), `.exe` preferred over `.msi`. WinSparkle has no
  channels: the `channel` query parameter picks one.
- **Tauri**: every Tauri format (`.exe`, `.msi`, `.AppImage`, `.deb`, `.rpm`) is minisign-signed at
  release with the Tauri key (same lookup as macOS); without a key it stays out of the Tauri feeds,
  and with the app's `pubkey` recorded an unsigned release is refused. Static manifests carry
  `{os}-{arch}-{installer}` keys plus `{os}-{arch}` for the preferred installer; the dynamic
  endpoint matches the exact installer the app runs as.
- **Rollout / halt / resume / delete** behave as on macOS: electron-updater stages itself from
  `stagingPercentage` (the lowest among a version's files); WinSparkle and Tauri see a partial release only with an `installId` (query
  or `X-Install-Id`) that hashes into the bucket. First-install links and `releases.json` list
  fully rolled-out releases only.
- **Analytics**: every feed check and download is counted (the dashboard's _Desktop updates_
  card: checks per updater and per app version, installs, downloads and bytes per release).
  Sparkle, WinSparkle and Electron report the app version in their user agent; for Tauri add
  `&current_version={{current_version}}` to the endpoint. Installs are counted from the
  `installId` that rollout bucketing uses.
- **APT repository**: every deb release is also served as a signed APT repository, one suite per
  channel. Users add it once and get updates through `apt upgrade` (no in-app updater needed):

  ```bash
  sudo curl -fsSLo /etc/apt/keyrings/<projectId>.asc <server>/feeds/<projectId>/linux/apt/key.asc
  echo "deb [signed-by=/etc/apt/keyrings/<projectId>.asc] <server>/feeds/<projectId>/linux/apt latest main" \
    | sudo tee /etc/apt/sources.list.d/<package>.list
  sudo apt update && sudo apt install <package>
  ```

  `release create` / `release list` print both lines for a channel with debs ("APT signing key",
  "APT source"). The index repeats the deb's own control file (version, `Depends`, description),
  which the CLI records at upload — a deb uploaded by an older CLI is not listed until uploaded
  again. `--rollout N` below 100 becomes apt's `Phased-Update-Percentage` (apt holds other machines
  on the previous version, "deferred due to phasing"); `halt` drops the release from the index. The
  server signs the repository (an Ed25519 key per project derived from its `APT_SIGNING_SECRET`);
  a server without that secret answers 404 there.

- Not supported: Squirrel.Windows, MSIX / App Installer, Velopack, zsync AppImage updates, YUM/DNF
  repositories for rpm.

## `submit` — upload to the stores

```bash
better-update submit --platform <ios|android> [--profile <name>=production] \
  (--latest | --id <buildId> | --path <ipa/aab|file://> | --url <url>) \
  [--what-to-test <text>] [--service-account-key-id <id>]
```

Submits a build to App Store Connect (iOS) or Google Play (Android), straight from the CLI. iOS
uploads prefer Apple's native **Build Upload API** when the upload auth is an ASC API key (chunked
presigned PUTs with a live progress bar; 10%-step progress lines in CI/piped output), falling back to
`xcrun altool` — always used for the Apple-ID app-specific-password auth, automatically when the
Build Upload API is unavailable or the IPA's version strings can't be read, or forced via
`BETTER_UPDATE_IOS_UPLOADER=altool` (see `references/cli.md` for the full submit flow). Provide
exactly one archive source (`--latest`/`--id`/`--path`/`--url`); if several are
passed, precedence is `--path` > `--url` > `--id` > `--latest`. `--what-to-test` is the iOS TestFlight "What to test" changelog;
`--service-account-key-id` overrides the Android service account from the submit profile. `--latest` is the
newest **store** build (`app-store` `.ipa`, `play-store` `.aab`), and `--id` accepts only such a build. With no
upload credentials the command uploads nothing and exits 5. (`build --auto-submit` runs build → submit in one
step, with the same iOS uploader selection.) Note: this performs the _upload/submission_ — it does not poll store **review**.

### Store feed — tell installed apps a newer binary exists

A public, unauthenticated, read-only feed names the newest store build a project released, so an
installed app can tell its user that a newer binary is in TestFlight / Google Play:

```
GET /feeds/<projectId>/ios/store.json[?profile=production]
GET /feeds/<projectId>/android/store.json[?profile=production]
```

```json
{ "version": "0.5.0", "buildNumber": "500", "runtimeVersion": "0.5.0" }
```

It describes the newest build (by upload time) of that platform and profile (default `production`)
with distribution `app-store` (iOS) or `play-store` (Android), an app version, and at least one
recorded submission. Only submissions of an uploaded build (`submit --latest` / `--id`, or
`build --auto-submit`) count; `--path` / `--url` submissions name no build. `buildNumber` and
`runtimeVersion` are `null` when the build has none. 404 when nothing qualifies; cached for 60 s;
CORS-open. The app compares `version` / `buildNumber` with its own — the feed does not know which
build is live in the store or has passed review.

## `fingerprint` — runtime compatibility check

better-update uses Expo's fingerprint to decide whether a build and an update are compatible. Two runs
with the same native sources produce the same hash.

```bash
better-update fingerprint generate [--platform <ios|android>] [--environment <name>] [--profile <name>]   # combined hash, or per-platform with --platform
better-update fingerprint compare [hash] [--build-id <id[,id]>] [--update-id <id[,id]>] [--platform <ios|android>] [--environment <name>] [--profile <name>]
```

- When the app config reads variables, pass the `--environment` / `--profile` of the build or publish:
  they are part of the hash. An app config that reads `EAS_BUILD_*` or `BETTER_UPDATE_BUILD_*` cannot match.
  A build recorded by an older CLI reports a mismatch once.

- `generate` prints the hash (and a `<N> sources` line when sources are present). `--platform` yields
  the per-platform hash that matches what's recorded on builds/updates.
- `compare`: the positional `hash` is optional. Two ids (combined `--build-id` + `--update-id` ≤ 2)
  compares both server-side; one id compares that vs the local project; a bare `hash` compares it vs
  local. Exit `0` match, `1` mismatch, `2` resolution/usage error — useful in CI to fail loudly when
  native code changes without a runtime-version bump.

## Putting it together (native-code change)

```bash
# 1. Refresh an expiring credential if needed (see credentials.md)
better-update credentials generate distribution-certificate --asc-key-id <id>
# 2. Build + upload (+ optionally submit)
better-update build --platform ios --profile production --message "Add native module X"
# 3. Confirm the new build covers the channels you care about
better-update builds compatibility-matrix
# 4. Submit to the store
better-update submit --platform ios --latest --what-to-test "New native module"
# 5. Once the binary is on devices, publish OTA against its runtime version (see publishing.md)
```
