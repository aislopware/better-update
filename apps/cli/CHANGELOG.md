# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [0.93.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.92.0...%40better-update%2Fcli%400.93.0) (2026-12-24)

### ⚠ BREAKING CHANGES

* **cli:** --json prints exactly one document for each command. In `builds install-link` read
  artifactUrl, installUrl and expires. An error answer such as 429 or 5xx has the tag ServerError
  instead of Unknown.
* **cli:** `app-store privacy` needs an Apple ID session, and neither it nor `app-review`
  accepts --asc-api-key-id.
* **cli:** `build` and `update publish` stop when `git status` fails, for example with
  "dubious ownership" in a container. Fix the checkout or pass --allow-dirty.
* **cli:** `credentials sync pull` takes only what is configured for the project. When several
  credentials match in CI, it exits 5 and writes nothing.
* **cli:** `fingerprint compare` has no hasSources, and `fingerprint generate` prints no
  source contents.
* **cli:** `submit` exits 5 when no iOS upload credentials are configured.
* **cli:** `update republish` by branch or channel refuses when the newest update was pulled
  to 0%.
* **cli:** a version from eas.json that cannot be applied safely leaves the Android files
  alone with a warning.
* **cli:** the fingerprint matches the one expo-updates computes in the app. For some projects
  the runtime version changes, so start their next publish as a small rollout.

### Bug Fixes

* **cli:** accept an artifact that Linux dates just before the build ([ace4ac0](https://github.com/aislopware/better-update/commit/ace4ac0217404b139cf7ab5cead5c6a16f2e98b6))
* **cli:** correct App Store Connect and submission commands ([cc35a4b](https://github.com/aislopware/better-update/commit/cc35a4b1c6e90c11d1aa3c07dca41351361aa39d))
* **cli:** import TestFlight testers through Apple's public API ([b1c06c5](https://github.com/aislopware/better-update/commit/b1c06c5d1c0da502fff5700041b81312c88df5e0))
* **cli:** keep the project unchanged while building ([e8d2f9e](https://github.com/aislopware/better-update/commit/e8d2f9e2019db8a7d08c2593e3a4338c44406c78))
* **cli:** make requests, exit codes and JSON output dependable ([0289771](https://github.com/aislopware/better-update/commit/0289771c5a79ee06b400d0941a66e34a1728ac7d))
* **cli:** publish, patch and roll back the right update ([20d8d66](https://github.com/aislopware/better-update/commit/20d8d66d364443ca9d0db29e25758b0046ce5f9e))
* **cli:** stop guessing which credentials belong to a project ([a88e64f](https://github.com/aislopware/better-update/commit/a88e64f8267948365c3d11fc742e58bad2b121a2))
* **cli:** write env files that every reader understands ([6b0fb1c](https://github.com/aislopware/better-update/commit/6b0fb1ce32c0aa24e860934cc3f4f6f415d64e6f))

## [0.92.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.91.3...%40better-update%2Fcli%400.92.0) (2026-12-02)

### Features

* **cli:** warn when devices cannot patch against an embedded baseline ([598ec9b](https://github.com/aislopware/better-update/commit/598ec9bef62c0acbd4c62d027e6c6a696bb650c1))

### Bug Fixes

* **install:** fail closed when the binary's checksum cannot be verified ([b6791cd](https://github.com/aislopware/better-update/commit/b6791cd93ac6b60c6c47551f2169f54428dae736))
* **install:** tolerate CRLF sums, match names exactly, name a failed digest ([703be75](https://github.com/aislopware/better-update/commit/703be759a29e2af712b0560d1644e4844f3c0b68))

## [0.91.3](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.91.2...%40better-update%2Fcli%400.91.3) (2026-12-01)

### Bug Fixes

* **cli:** roll back to embedded on the reverted update's runtime ([c019de0](https://github.com/aislopware/better-update/commit/c019de066be93abf3bc6b1a8b576392bd5f162e7))
* **cli:** skip directives when targeting rollbacks; finish embedded reverts with rollback ([10a0e01](https://github.com/aislopware/better-update/commit/10a0e01176e1addd48825c193f9649f632e606a7))
* **server:** leave the CLI's patch-base fetch out of download analytics ([8e317af](https://github.com/aislopware/better-update/commit/8e317af315cdfffa6d54fa677ee76692b7dc4000))

## [0.91.2](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.91.1...%40better-update%2Fcli%400.91.2) (2026-12-01)

### Bug Fixes

* **cli:** count a published platform live once its row exists ([4654c71](https://github.com/aislopware/better-update/commit/4654c7161de901188716639736869ef85199129b))
* **cli:** keep the original error on a partial publish, never retry it ([3c145da](https://github.com/aislopware/better-update/commit/3c145dac68340a9d613bfbb86bbdb48891164a87))
* **cli:** refuse unsafe reverts and report partial ones ([e02c910](https://github.com/aislopware/better-update/commit/e02c910cef25ff970158348d7e4d4b70e6602431))
* **cli:** report already-live updates when publish fails part way ([0f61c07](https://github.com/aislopware/better-update/commit/0f61c07c62f60459481ef2699a0c24220b9b1f2b))
* **cli:** revert a branch per runtime version, not across runtimes ([7fff09d](https://github.com/aislopware/better-update/commit/7fff09df192bcae751ce7c7d00b5661c700515f4))
* **cli:** revert per platform and runtime, defaulting to the newest group ([1f693a1](https://github.com/aislopware/better-update/commit/1f693a1b46c95b81e4c0eecbf84d67dc1742f5f9))

## [0.91.1](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.91.0...%40better-update%2Fcli%400.91.1) (2026-12-01)

### Bug Fixes

* **cli:** resolve a profile's missing environment the way EAS does ([e9c3d2d](https://github.com/aislopware/better-update/commit/e9c3d2dbd004354be76add72403199d12e28c71b))

## [0.91.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.90.0...%40better-update%2Fcli%400.91.0) (2026-12-01)

### Features

* **cli:** read eas.json build profiles the way EAS does ([65b8b07](https://github.com/aislopware/better-update/commit/65b8b0731aa905c7c5345a11641f59c94a11d9d6))

### Bug Fixes

* **cli:** address review of eas.json mapping and robot grant ([ef98c19](https://github.com/aislopware/better-update/commit/ef98c191c2e94b519ca997f3d18f01e26dfbad22))
* **cli:** cache the env-vault key on credentials unlock ([df8cd44](https://github.com/aislopware/better-update/commit/df8cd44928e3feb83847a6384902a99ae551a7e8))
* **cli:** unlock the vault before minting a robot and emit one envelope ([8e42641](https://github.com/aislopware/better-update/commit/8e426411699c0143c8d4ef6130d07348487c4271))

## [0.90.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.89.1...%40better-update%2Fcli%400.90.0) (2026-11-30)

### Features

* keep a critical desktop release required in electron-updater feeds ([0965d3a](https://github.com/aislopware/better-update/commit/0965d3a9b5508d7d9a3772e408c2a381de2d59e1))

## [0.89.1](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.89.0...%40better-update%2Fcli%400.89.1) (2026-11-11)

**Note:** Version bump only for package @better-update/cli

## [0.89.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.88.1...%40better-update%2Fcli%400.89.0) (2026-11-10)

### Features

* **cli:** opt-in stable build dir so ccache can hit ([d463425](https://github.com/aislopware/better-update/commit/d46342564f445ed39154b6ee7a548e0a216b4dc8))

## [0.88.1](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.88.0...%40better-update%2Fcli%400.88.1) (2026-11-10)

### Bug Fixes

* **cli:** wait out a new ASC app and resolve the submit bundle id ([96bf3b2](https://github.com/aislopware/better-update/commit/96bf3b2928b5446439df5020638991253256c662))

## [0.88.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.87.0...%40better-update%2Fcli%400.88.0) (2026-11-10)

### Features

* **cli:** let a build skip or filter the staged install ([27c2d05](https://github.com/aislopware/better-update/commit/27c2d05f8d5fe0f67c4c8ff40d3065a28ec46cc3))

## [0.87.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.86.0...%40better-update%2Fcli%400.87.0) (2026-11-10)

### Features

* **cli:** skip Xcode's index store in CLI builds ([6b5a2aa](https://github.com/aislopware/better-update/commit/6b5a2aa399463514ac886888a33753c3c4a28c3b))

## [0.86.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.85.1...%40better-update%2Fcli%400.86.0) (2026-11-10)

### Features

* **cli:** cut build overhead before the native build ([ed28052](https://github.com/aislopware/better-update/commit/ed2805274a334f92db3d4fa087fde3c5e5b0b2ea))

## [0.85.1](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.85.0...%40better-update%2Fcli%400.85.1) (2026-10-30)

**Note:** Version bump only for package @better-update/cli

## [0.85.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.84.0...%40better-update%2Fcli%400.85.0) (2026-10-07)

### Features

* **cli:** record a deb's control file when uploading it ([97a19e5](https://github.com/aislopware/better-update/commit/97a19e55fcdc898d195d5687892f82f2602b1e3e))
* **server:** serve deb releases as a signed APT repository ([8e9ff22](https://github.com/aislopware/better-update/commit/8e9ff228cdc4a186e86901c09d1bcd669ed0024f))

### Bug Fixes

* **cli:** keep the windows source map out of the release ([ae96d58](https://github.com/aislopware/better-update/commit/ae96d580ceb87f690b021c852e5679c9fc24f242))

## [0.84.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.83.0...%40better-update%2Fcli%400.84.0) (2026-10-06)

### Features

* **cli:** ship a windows x64 binary ([c2850b0](https://github.com/aislopware/better-update/commit/c2850b0db9b334a97df080f16c20ce651925b558))

## [0.83.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.82.1...%40better-update%2Fcli%400.83.0) (2026-10-06)

### Features

* **cli:** build, upload and release Windows and Linux desktop apps ([49b85c0](https://github.com/aislopware/better-update/commit/49b85c09846b0dcdcb2fc89755b3f67ead0923d7))
* count desktop feed checks and downloads ([2907ffd](https://github.com/aislopware/better-update/commit/2907ffdbfbfccf4aa1c68abe9410c519819a3e65))
* make Sparkle binary deltas for macOS releases ([369140c](https://github.com/aislopware/better-update/commit/369140ced5327e26c155d4b31585a88c41b4a9f1))
* serve Windows and Linux desktop builds through the update feeds ([be4fb1e](https://github.com/aislopware/better-update/commit/be4fb1e0e63c2f4f4cd2177c7c4183d759a6ecf5))

### Bug Fixes

* **cli:** give electron-builder the build keychain instead of the .p12 ([fce0225](https://github.com/aislopware/better-update/commit/fce022525dc078842457b9453a4c43f0232b9daf))
* **cli:** keep symlinks as written when staging a build ([d48395f](https://github.com/aislopware/better-update/commit/d48395f870b855219a4b500e2dd4776711168700))

## [0.82.1](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.82.0...%40better-update%2Fcli%400.82.1) (2026-10-06)

**Note:** Version bump only for package @better-update/cli

## [0.82.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.81.0...%40better-update%2Fcli%400.82.0) (2026-10-06)

### Features

* **cli:** give a bare binary a fixed code-signing identifier with macos sign --identifier ([e8e0db1](https://github.com/aislopware/better-update/commit/e8e0db11460df1a1830a418d4e76701d66c7f762))

## [0.81.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.80.2...%40better-update%2Fcli%400.81.0) (2026-10-06)

### Features

* **macos:** ship Developer ID apps through Sparkle, electron-updater and Tauri feeds ([2812157](https://github.com/aislopware/better-update/commit/2812157bf23941fd815df0fdb821b6526cba6682))

## [0.80.2](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.80.1...%40better-update%2Fcli%400.80.2) (2026-10-05)

**Note:** Version bump only for package @better-update/cli

## [0.80.1](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.80.0...%40better-update%2Fcli%400.80.1) (2026-09-29)

### Bug Fixes

* **cli:** run pod install through bundler when the project has a Gemfile ([83a3b70](https://github.com/aislopware/better-update/commit/83a3b704b4351bee88325a6475bcbff77242719e))

## [0.80.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.79.3...%40better-update%2Fcli%400.80.0) (2026-09-14)

### ⚠ BREAKING CHANGES

* **cli:** @better-update/cli and its @better-update/cli-<platform>
  packages on npm are deprecated and receive no new versions. Install with
  curl -fsSL https://raw.githubusercontent.com/aislopware/better-update/main/install.sh | sh

### Features

* **cli:** stop publishing the CLI to npm ([b16adcd](https://github.com/aislopware/better-update/commit/b16adcd6b199084f48604ee3991712313dfb3c82))

### Bug Fixes

* **cli:** resolve app.json config plugins from the user's node_modules in the binary ([6172e5b](https://github.com/aislopware/better-update/commit/6172e5b9888ce659c2b825eb3fd527efa666fd2d)), references [oven-sh/bun#42368](https://github.com/oven-sh/bun/issues/42368)

## [0.79.3](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.79.2...%40better-update%2Fcli%400.79.3) (2026-09-13)

### Bug Fixes

* **cli:** evaluate app.config.ts dynamic configs inside the compiled binary ([fd765d0](https://github.com/aislopware/better-update/commit/fd765d00c3b5a4607276103772b388785954526d))

## [0.79.2](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.79.1...%40better-update%2Fcli%400.79.2) (2026-09-12)

### Bug Fixes

* **cli:** drop the sibling .map bun compile leaves next to the binary ([12301c3](https://github.com/aislopware/better-update/commit/12301c3ad4cc779523651d03fc472b6ad44aa6c9))
* **install:** put the binary in ~/.local/bin instead of a bespoke ~/.better-update/bin ([25ffd04](https://github.com/aislopware/better-update/commit/25ffd0492f5440a516a2b222d9ec907ea95f93a0))

## [0.79.1](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.79.0...%40better-update%2Fcli%400.79.1) (2026-09-12)

**Note:** Version bump only for package @better-update/cli

## [0.79.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fcli%400.78.1...%40better-update%2Fcli%400.79.0) (2026-09-12)

### ⚠ BREAKING CHANGES

* **cli:** `--enabled false` style values become `--no-enabled`; `--wizard` is gone;
  `fingerprint compare --build-id a,b` also accepts repeated flags; unknown flags/values are usage
  errors (exit 2) instead of being ignored.
* **cli:** `@better-update/cli` on npm is now a launcher for the
  platform binary packages (macOS arm64 + Linux only, optional dependencies
  must stay enabled); the CLI itself no longer runs under Node.

### Features

* **cli:** rebuild the CLI on effect/unstable/cli and add an integration tier ([989c272](https://github.com/aislopware/better-update/commit/989c272125675322afd279cf069ae86979f5b91a))
* **cli:** ship the CLI as a bun-compiled standalone binary ([6e83cf7](https://github.com/aislopware/better-update/commit/6e83cf7c236d12969b637e5c19aea47d3f6e382f))
* **credentials:** accept individual App Store Connect API keys without an issuer ID ([e83adcf](https://github.com/aislopware/better-update/commit/e83adcf35808a39b7a7a97628ca357f5998de67b))

### Bug Fixes

* **deps:** update every package to latest and drop account.issuer for better-auth 1.7.3 ([422accf](https://github.com/aislopware/better-update/commit/422accf9abf66d9ebe6a2a6799c0e793df9946c5)), closes [#8209](https://github.com/aislopware/better-update/issues/8209)

## [0.78.1](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.78.0...%40better-update%2Fcli%400.78.1) (2026-09-11)

### Bug Fixes

* **cli:** pin @effect/platform-node-shared to the effect rc ([6e9a386](https://github.com/better-update/better-update/commit/6e9a3860e87583d54b20eb01e8bb55d85d8f7387))

## [0.78.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.77.3...%40better-update%2Fcli%400.78.0) (2026-09-11)

### Features

* **build:** attach a universal APK to Android App Bundle builds ([621ff9b](https://github.com/better-update/better-update/commit/621ff9b8afe830ecd1062847d8c03b9b47e72a32))

## [0.77.3](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.77.2...%40better-update%2Fcli%400.77.3) (2026-08-29)

**Note:** Version bump only for package @better-update/cli

## [0.77.2](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.77.1...%40better-update%2Fcli%400.77.2) (2026-08-29)

### Bug Fixes

* **server:** keep _tag in unified error bodies ([5a55594](https://github.com/better-update/better-update/commit/5a555947792865bab4ba34c09b8923ca2906d2d1))

## [0.77.1](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.77.0...%40better-update%2Fcli%400.77.1) (2026-08-23)

**Note:** Version bump only for package @better-update/cli

## [0.77.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.76.0...%40better-update%2Fcli%400.77.0) (2026-08-19)

### Features

* cut over to effect 4.0.0-rc.110 and update every workspace dependency ([3082ecb](https://github.com/better-update/better-update/commit/3082ecb9ff6e6a9b43b23dde30968c2f0956f62d))

## [0.76.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.75.0...%40better-update%2Fcli%400.76.0) (2026-08-18)

### Features

* manage macOS signing certificates as a first-class credential type ([1db1328](https://github.com/better-update/better-update/commit/1db132849d1bab9526cd343b1c4ededbc172979c))

## [0.75.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.74.1...%40better-update%2Fcli%400.75.0) (2026-08-18)

### Features

* track bundle delivery in Analytics Engine and surface read failures ([8907dfa](https://github.com/better-update/better-update/commit/8907dfaabe973894f94fc7954ea90d2224718554))

## [0.74.1](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.74.0...%40better-update%2Fcli%400.74.1) (2026-08-14)

### Bug Fixes

* **cli:** prompt for the device passphrase once per command ([1857734](https://github.com/better-update/better-update/commit/18577349bfd6b9c27e69ca6932a23beac07c37cd))

## [0.74.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.73.2...%40better-update%2Fcli%400.74.0) (2026-08-11)

### Features

* **cli:** list TestFlight tester feedback ([75f5fbc](https://github.com/better-update/better-update/commit/75f5fbcc1c8503f6df3e843cf42ab875efc4596d))

## [0.73.2](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.73.1...%40better-update%2Fcli%400.73.2) (2026-08-11)

### Bug Fixes

* **cli:** read the integer spelling of a native build number ([abb75d5](https://github.com/better-update/better-update/commit/abb75d5e574ac3ae87234370029a0ad103e46df3))

## [0.73.1](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.73.0...%40better-update%2Fcli%400.73.1) (2026-08-09)

**Note:** Version bump only for package @better-update/cli

## [0.73.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.72.0...%40better-update%2Fcli%400.73.0) (2026-08-09)

### Features

* require the Android keystore certificate expiry ([ee219b8](https://github.com/better-update/better-update/commit/ee219b8d188d5ba77be537a280aca337a2beec18))

### Bug Fixes

* **cli:** key the cached vault key by organization ([25ffb71](https://github.com/better-update/better-update/commit/25ffb718f84fd546ee98252e8fa5862d91a855b4))

## [0.72.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.71.7...%40better-update%2Fcli%400.72.0) (2026-08-09)

### Features

* record and surface Android keystore certificate expiry ([ef7b5c4](https://github.com/better-update/better-update/commit/ef7b5c42946a502d2bb1dcf97258984d618a7557))

## [0.71.7](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.71.6...%40better-update%2Fcli%400.71.7) (2026-08-09)

### Bug Fixes

* publish updates by projectId, not the Expo slug ([54b799d](https://github.com/better-update/better-update/commit/54b799da7f27895ff2f0ceb4981ac0c27b407de4))

## [0.71.6](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.71.5...%40better-update%2Fcli%400.71.6) (2026-08-09)

**Note:** Version bump only for package @better-update/cli

## [0.71.5](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.71.4...%40better-update%2Fcli%400.71.5) (2026-08-04)

### Bug Fixes

* **cli:** cover the custom iOS strategy and gate OTA config reads on expo-updates ([c570bf8](https://github.com/better-update/better-update/commit/c570bf816d1bf5a32722852785b3da599c67856f))
* **cli:** derive runtimeVersion and update channel from the Expo config, not the project type ([0cf09d4](https://github.com/better-update/better-update/commit/0cf09d47a90b9fd7e339fc959f569142ae18a4e8)), references [#1469](https://github.com/better-update/better-update/issues/1469)
* **cli:** warn instead of failing when the OTA channel has no injection target ([e71b2ca](https://github.com/better-update/better-update/commit/e71b2caa8748694d32b2db2609d9cfe571c0be51))

## [0.71.4](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.71.3...%40better-update%2Fcli%400.71.4) (2026-08-04)

### Bug Fixes

* **cli:** regenerate stale provisioning profiles without a session ([13689e4](https://github.com/better-update/better-update/commit/13689e4ea491e99477a38a7591d1ac11b6c8c8d6))

## [0.71.3](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.71.2...%40better-update%2Fcli%400.71.3) (2026-08-03)

### Bug Fixes

* **cli:** capture the Android proguard mapping by exact file name ([3d66db5](https://github.com/better-update/better-update/commit/3d66db554a3c1979afdc72043cd24589dff6f695))

## [0.71.2](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.71.1...%40better-update%2Fcli%400.71.2) (2026-08-03)

**Note:** Version bump only for package @better-update/cli

## [0.71.1](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.71.0...%40better-update%2Fcli%400.71.1) (2026-07-29)

**Note:** Version bump only for package @better-update/cli

## [0.71.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.70.1...%40better-update%2Fcli%400.71.0) (2026-07-27)

### Features

* **config:** render deployment identity from untracked BU_* values ([1ed97dd](https://github.com/better-update/better-update/commit/1ed97ddfba1d051f8fcf24de3f876a2b03cd796a))

### Bug Fixes

* **bsdiff:** license the crate and the published packages under MIT ([6895262](https://github.com/better-update/better-update/commit/68952626fb601ac4255bf95e2810a9aab7ebb0db))

## [0.70.1](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.70.0...%40better-update%2Fcli%400.70.1) (2026-07-27)

**Note:** Version bump only for package @better-update/cli

## [0.70.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.69.1...%40better-update%2Fcli%400.70.0) (2026-07-21)

### Features

* **cli:** add macos sign + notarize commands ([ed644c7](https://github.com/better-update/better-update/commit/ed644c72e03a6d2f247c2ed8c69ba094082cadd5))

## [0.69.1](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.69.0...%40better-update%2Fcli%400.69.1) (2026-07-19)

**Note:** Version bump only for package @better-update/cli

## [0.69.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.68.1...%40better-update%2Fcli%400.69.0) (2026-07-17)

### Features

* **cli:** prefer the App Store Connect public API over cookie sessions ([2798a9d](https://github.com/better-update/better-update/commit/2798a9d0968d21a88db3665d189bc66ad5193c23))

## [0.68.1](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.68.0...%40better-update%2Fcli%400.68.1) (2026-07-16)

**Note:** Version bump only for package @better-update/cli

## [0.68.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.67.1...%40better-update%2Fcli%400.68.0) (2026-07-16)

### Features

* server-side pagination, search and name embedding across all lists and pickers ([eb9f82b](https://github.com/better-update/better-update/commit/eb9f82bcd98093b922b0eb13c530e68643b55b7b))

## [0.67.1](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.67.0...%40better-update%2Fcli%400.67.1) (2026-07-15)

**Note:** Version bump only for package @better-update/cli

## [0.67.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.66.0...%40better-update%2Fcli%400.67.0) (2026-07-15)

### Features

* **cli:** ask shared interactive questions once across multi-item loops ([f5743b1](https://github.com/better-update/better-update/commit/f5743b1321e1d97c6e7f63d20f360b7591d56762))

## [0.66.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.65.0...%40better-update%2Fcli%400.66.0) (2026-07-14)

### Features

* **cli:** build --platform all runs ios + android in parallel ([03ce165](https://github.com/better-update/better-update/commit/03ce1658df340a54a5932b03f7a5a5618b49b64b))

## [0.65.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.64.1...%40better-update%2Fcli%400.65.0) (2026-07-14)

### Features

* **cli:** close eas-cli v20/v21 update-parity gaps ([1705856](https://github.com/better-update/better-update/commit/170585627d873b165bd522f6a14f06558e219152)), references [#3891](https://github.com/better-update/better-update/issues/3891) [#3825](https://github.com/better-update/better-update/issues/3825)
* **cli:** multi-account Apple login with session switching ([66f39e7](https://github.com/better-update/better-update/commit/66f39e7f160954919fc9f78fb067850ede88ffc5))

## [0.64.1](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.64.0...%40better-update%2Fcli%400.64.1) (2026-07-13)

**Note:** Version bump only for package @better-update/cli

## [0.64.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.63.0...%40better-update%2Fcli%400.64.0) (2026-07-09)

### Features

* **debug-symbols:** capture and store dSYMs, R8 mappings, and JS sourcemaps for crash symbolication ([b6135b0](https://github.com/better-update/better-update/commit/b6135b0260f8c12b9d2770e9b304338b8ba1a4ac))

## [0.63.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.62.0...%40better-update%2Fcli%400.63.0) (2026-07-09)

### Features

* **credentials:** org-wide all-projects bindings and compact project chips ([4ee6da8](https://github.com/better-update/better-update/commit/4ee6da8fa08dd47181c4dd44c47c1bc4f8356eba))

## [0.62.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.61.1...%40better-update%2Fcli%400.62.0) (2026-07-08)

### Features

* **cli:** store the Apple ID cookie session in the OS keychain ([fe75ab9](https://github.com/better-update/better-update/commit/fe75ab96488bc8bb2f936ffedd6367d9b406ed54))
* **cli:** unify ASC API key resolution with team pickers and create-from-Apple-ID ([c6359ff](https://github.com/better-update/better-update/commit/c6359ffaa2708369698e32f04fd932b53100827c))
* migrate dashboard to shadcn base-ui and purge coss/ui ([ee53d73](https://github.com/better-update/better-update/commit/ee53d73937502be27af11b38f62164a1c309c935)), references [#626](https://github.com/better-update/better-update/issues/626)

### Bug Fixes

* **cli:** build ad-hoc profiles from the reconciled UDID roster ([416d824](https://github.com/better-update/better-update/commit/416d8245c4eb9703cda904a8929dec4b4054462c))

## [0.61.1](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.61.0...%40better-update%2Fcli%400.61.1) (2026-07-08)

### Bug Fixes

* **robots:** stamp project_id on robot audit entries ([9cb8a37](https://github.com/better-update/better-update/commit/9cb8a37efb33271286c9adab35e437b412813e41))

## [0.61.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.60.0...%40better-update%2Fcli%400.61.0) (2026-07-08)

### Features

* **robots:** allow renaming and role changes with audit logging ([dde4d2f](https://github.com/better-update/better-update/commit/dde4d2f3faf9adbfeb9f9f8e27fe6d5a4c1bf782))

## [0.60.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.59.1...%40better-update%2Fcli%400.60.0) (2026-07-08)

### ⚠ BREAKING CHANGES

* **authz:** robot-accounts API responses drop hasBearer and require
  project/role/bearer; CLIs at or below 0.59.1 fail to decode them.

### Features

* **authz:** drop legacy robot accounts for good ([7ee6545](https://github.com/better-update/better-update/commit/7ee6545638e576c7dda7425b072e0ea730b2255c))
* **cli:** add org list/switch for the session's active organization ([dfe17ac](https://github.com/better-update/better-update/commit/dfe17acb0103719bed9b54e107a58f802321b27e))

## [0.59.1](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.59.0...%40better-update%2Fcli%400.59.1) (2026-07-06)

### Bug Fixes

* **cli:** label the surviving-recipient list during rotate confirmations ([a92dfe5](https://github.com/better-update/better-update/commit/a92dfe597119d510b3b4768a95622755ae60fc8d))

## [0.59.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.58.2...%40better-update%2Fcli%400.59.0) (2026-07-06)

### Features

* **cli:** cover both vaults on grant and add access grant-env ([20e0313](https://github.com/better-update/better-update/commit/20e03139a48bed28bc1a46111ee2b3fc8dd882df))

## [0.58.2](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.58.1...%40better-update%2Fcli%400.58.2) (2026-07-04)

### Bug Fixes

* **cli:** push team-less devices during device sync ([a7a2947](https://github.com/better-update/better-update/commit/a7a29473e3a6eb3e15df24320b87aea8c2ff2757))

## [0.58.1](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.58.0...%40better-update%2Fcli%400.58.1) (2026-07-04)

**Note:** Version bump only for package @better-update/cli

## [0.58.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.57.0...%40better-update%2Fcli%400.58.0) (2026-07-04)

**Note:** Version bump only for package @better-update/cli

## [0.57.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.56.0...%40better-update%2Fcli%400.57.0) (2026-07-04)

**Note:** Version bump only for package @better-update/cli

## [0.56.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.55.0...%40better-update%2Fcli%400.56.0) (2026-07-04)

**Note:** Version bump only for package @better-update/cli

## [0.55.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.54.0...%40better-update%2Fcli%400.55.0) (2026-07-04)

**Note:** Version bump only for package @better-update/cli

## [0.54.0](https://github.com/better-update/better-update/compare/%40better-update%2Fcli%400.53.2...%40better-update%2Fcli%400.54.0) (2026-07-03)

**Note:** Version bump only for package @better-update/cli

## [0.53.2](https://github.com/better-update/better-update/compare/@better-update/cli@0.53.1...@better-update/cli@0.53.2) (2026-07-02)

### Bug Fixes

* **cli:** self-heal stale keychain entries when caching the vault key ([4bc3001](https://github.com/better-update/better-update/commit/4bc3001105371cd32ffd4fb670dd2d791397afd6))

## [0.53.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.53.0...@better-update/cli@0.53.1) (2026-07-02)

**Note:** Version bump only for package @better-update/cli

## [0.53.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.52.0...@better-update/cli@0.53.0) (2026-07-02)

### Features

* **auth:** consolidate API key + identity into org-owned robot accounts ([ae5dcd5](https://github.com/better-update/better-update/commit/ae5dcd5c70062ebc98af6407ccb35b197853dbff))
* **auth:** harden robot accounts post-audit ([c667ad1](https://github.com/better-update/better-update/commit/c667ad1b420717fb7826d0e3fc5a54b01dcb71ed))

## [0.52.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.51.0...@better-update/cli@0.52.0) (2026-07-01)

### Features

* **cli:** validate What to Test pre-upload + testflight whats-new --latest ([fc51d09](https://github.com/better-update/better-update/commit/fc51d09faf44963b8343df6341566b252ca61c3e))
* **submit:** idempotent iOS submit + metadata-complete status ([947961d](https://github.com/better-update/better-update/commit/947961d70154fa7947cfed6383bbf623dd128a8b))

## [0.51.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.50.1...@better-update/cli@0.51.0) (2026-07-01)

### Features

* **cli:** hard-block versions the server has retired ([83efd81](https://github.com/better-update/better-update/commit/83efd8176a1f06222d76e724a8be316568e44513))

## [0.50.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.50.0...@better-update/cli@0.50.1) (2026-07-01)

**Note:** Version bump only for package @better-update/cli

## [0.50.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.49.1...@better-update/cli@0.50.0) (2026-07-01)

### Features

* add per-variable env var documentation (label/description) ([044cdc1](https://github.com/better-update/better-update/commit/044cdc1b1706b23cc266961169ca9ae75228a90e))

## [0.49.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.49.0...@better-update/cli@0.49.1) (2026-07-01)

**Note:** Version bump only for package @better-update/cli

## [0.49.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.48.0...@better-update/cli@0.49.0) (2026-06-30)

### Features

* **cli:** add ASC visibility + inventory commands (Wave 3) ([bbaf241](https://github.com/better-update/better-update/commit/bbaf2416fbd7f206a5bbd078344088ce6d4a7b6c)), closes [#1](https://github.com/better-update/better-update/issues/1)
* **cli:** add headless app-store + testflight command groups ([bb58168](https://github.com/better-update/better-update/commit/bb581683bb19bcdce3e61588f44730529ab7b4d5))
* **cli:** add TestFlight depth + App Store metadata commands (Wave 2) ([51a6ff2](https://github.com/better-update/better-update/commit/51a6ff223ae8dea48bed132673c3fc230ec40e7c))
* **cli:** map remaining App Store Connect surface (Waves 4-6) ([95dea8d](https://github.com/better-update/better-update/commit/95dea8d7ff76b5497cb70b54824dcaeb9696444a))

### Bug Fixes

* **cli:** make App.createAsync hints fire (match err.code) + dedupe ([7ee586a](https://github.com/better-update/better-update/commit/7ee586a99b45e1b91354313f745cc3887535c8dd))
* **cli:** resolve projectId before evaluating app.config on publish ([21dd7d5](https://github.com/better-update/better-update/commit/21dd7d5eec6a51447844b55af2ccc86c19aacda4))

## [0.48.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.47.5...@better-update/cli@0.48.0) (2026-06-30)

### Features

* **cli:** materialize eas.json version + decrypted env into bare native builds ([9747c1b](https://github.com/better-update/better-update/commit/9747c1b9cb7d59595f98c817738bdef427c03658))

## [0.47.5](https://github.com/better-update/better-update/compare/@better-update/cli@0.47.4...@better-update/cli@0.47.5) (2026-06-30)

### Bug Fixes

* **cli:** default stored ASC API key name to its App Store Connect nickname ([0175373](https://github.com/better-update/better-update/commit/01753730599ca22ec82fc745335319697940d7c6))

## [0.47.4](https://github.com/better-update/better-update/compare/@better-update/cli@0.47.3...@better-update/cli@0.47.4) (2026-06-30)

### Bug Fixes

* **cli:** surface altool's real upload error from its xml output ([3ed71a9](https://github.com/better-update/better-update/commit/3ed71a92dec50a068028f3b82e856a450fd495b6))

## [0.47.3](https://github.com/better-update/better-update/compare/@better-update/cli@0.47.2...@better-update/cli@0.47.3) (2026-06-30)

### Bug Fixes

* **cli:** locate the ASC .p8 for altool via API_PRIVATE_KEYS_DIR ([f6e06dd](https://github.com/better-update/better-update/commit/f6e06dd11571ac01ad42c9268e07e92e4eef47f3))

## [0.47.2](https://github.com/better-update/better-update/compare/@better-update/cli@0.47.1...@better-update/cli@0.47.2) (2026-06-30)

### Bug Fixes

* **cli:** require a non-blank ASC app name, pre-fill for non-Expo projects ([a36728c](https://github.com/better-update/better-update/commit/a36728c745cbb9dad9900b2eb71bd199c6c1c491))

## [0.47.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.47.0...@better-update/cli@0.47.1) (2026-06-30)

### Bug Fixes

* **cli:** default ASC app name from app.json and pass companyName on auto-create ([b16939a](https://github.com/better-update/better-update/commit/b16939ae9e2458cb9214577e566a081ff124f2de))

## [0.47.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.46.1...@better-update/cli@0.47.0) (2026-06-30)

### Features

* **cli:** auto-create ASC app on submit + headless apple-utils TestFlight ([a0d0ae6](https://github.com/better-update/better-update/commit/a0d0ae6dc031d27dce97d255e42ff8e4e186482a))
* **web:** label ASC API key table first column "Identifier" ([8be300b](https://github.com/better-update/better-update/commit/8be300b257eb09beebaccad96961a94d804ca6df))

## [0.46.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.46.0...@better-update/cli@0.46.1) (2026-06-29)

### Bug Fixes

* **cli:** cap ASC API key nickname at Apple's 30-char limit ([fdc809c](https://github.com/better-update/better-update/commit/fdc809cef84ff68bf2edc880e26d6e1bc58b53fd))

## [0.46.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.45.0...@better-update/cli@0.46.0) (2026-06-29)

### Features

* **cli:** auto-resolve or create an ASC API key during submit ([24750e6](https://github.com/better-update/better-update/commit/24750e64ddddb7d8bc978b43ffcd4d71bb512bcb))

## [0.45.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.44.1...@better-update/cli@0.45.0) (2026-06-29)

### Features

* **cli:** auto-create ASC API key from Apple ID login ([cceaa25](https://github.com/better-update/better-update/commit/cceaa2527a50001293d8b3e08ddde00ff24bcd6b))

## [0.44.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.44.0...@better-update/cli@0.44.1) (2026-06-29)

**Note:** Version bump only for package @better-update/cli

## [0.44.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.43.0...@better-update/cli@0.44.0) (2026-06-29)

### Features

* **vault:** env-vault default + browser self-enroll & admin grant ([9218872](https://github.com/better-update/better-update/commit/92188721387b8ad2f148391d0922f6f65aefb0ae))

## [0.43.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.42.1...@better-update/cli@0.43.0) (2026-06-29)

### Features

* **cli:** account create/link, env-vault cutover/rotate, passphrase change ([dcb67ec](https://github.com/better-update/better-update/commit/dcb67ec0ceb78b98139bb343a7b9e7cb96a91208))

### Bug Fixes

* **cli:** default-import @expo/config-plugins so the CLI loads under Node ESM ([b16cb38](https://github.com/better-update/better-update/commit/b16cb387fb3663a8179b29a41bdc973308296ab6))
* **credentials:** match Apple cert serials ignoring leading zeros ([59bba45](https://github.com/better-update/better-update/commit/59bba45e11e715249cdcc9f725a7695e8ada3ea9))

## [0.42.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.42.0...@better-update/cli@0.42.1) (2026-06-26)

### Bug Fixes

* **cli:** ignore dynamic Gradle applicationId, fall back to Expo/eas config ([521319a](https://github.com/better-update/better-update/commit/521319a5a333d24537d4ea70f52de659a8c3494f))

## [0.42.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.41.2...@better-update/cli@0.42.0) (2026-06-26)

### Features

* **credentials:** show keystore --name distinct from key alias ([1c7e395](https://github.com/better-update/better-update/commit/1c7e3956cf26a32ec9099096401bfff35c1ca1c8))

## [0.41.2](https://github.com/better-update/better-update/compare/@better-update/cli@0.41.1...@better-update/cli@0.41.2) (2026-06-25)

**Note:** Version bump only for package @better-update/cli

## [0.41.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.41.0...@better-update/cli@0.41.1) (2026-06-24)

### Bug Fixes

* **cli:** make staged tree clean so expo prebuild never prompts on git status ([6d81065](https://github.com/better-update/better-update/commit/6d81065a8d7420ecb0c5d8c7f59197d0d1fe4a20))

## [0.41.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.40.2...@better-update/cli@0.41.0) (2026-06-23)

### Features

* **cli:** configure signing credentials per iOS target incl. app extensions ([ea0f41a](https://github.com/better-update/better-update/commit/ea0f41a4a9d32598b49442121b86c7ffc633350c))

### Bug Fixes

* **cli:** honor nested .gitignore files in build staging ([82a5c1f](https://github.com/better-update/better-update/commit/82a5c1f55e6194778324e05ec3abff255fec1d7f))

## [0.40.2](https://github.com/better-update/better-update/compare/@better-update/cli@0.40.1...@better-update/cli@0.40.2) (2026-06-23)

**Note:** Version bump only for package @better-update/cli

## [0.40.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.40.0...@better-update/cli@0.40.1) (2026-06-23)

**Note:** Version bump only for package @better-update/cli

## [0.40.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.39.2...@better-update/cli@0.40.0) (2026-06-23)

### Features

* **projects:** archive/unarchive with read-only enforcement (BU-2) ([d677f49](https://github.com/better-update/better-update/commit/d677f49176580a95aacde53495fd81dedc88ac7f)) - by @trancong12102

## [0.39.2](https://github.com/better-update/better-update/compare/@better-update/cli@0.39.1...@better-update/cli@0.39.2) (2026-06-22)

### Bug Fixes

* **cli:** repair OTA publish (411 asset upload + duplicate asset keys) ([7f240e1](https://github.com/better-update/better-update/commit/7f240e18cf48c0f65528cb52b0b2900d4f776ea1)) - by @trancong12102

## [0.39.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.39.0...@better-update/cli@0.39.1) (2026-06-18)

### Bug Fixes

* repoint better-update.dev to updates.jmango360.dev ([3f36350](https://github.com/better-update/better-update/commit/3f36350247d4be30c8fc7bf803b136b112aa75ef)) - by @trancong12102

## [0.39.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.38.0...@better-update/cli@0.39.0) (2026-06-17)

### Features

* **cli:** client-side store submission at EAS parity ([a044ad2](https://github.com/better-update/better-update/commit/a044ad2dbd3e22f62f98b37dc4b3910eb7cf3a1b)) - by @trancong12102

## [0.38.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.37.0...@better-update/cli@0.38.0) (2026-06-17)

### Features

* add Apple push/pay/pass-type cert vault + iOS dev-build install link ([95228b5](https://github.com/better-update/better-update/commit/95228b5f15b4b96ec227ae43c4ae6f3ace862349)) - by @trancong12102
* **cli:** always remind about new versions with a 5-minute check cache ([44e0d3a](https://github.com/better-update/better-update/commit/44e0d3ab8f37f7eb8dc4e6d178944f31e2e3068d)) - by @trancong12102
* **cli:** scaffold default eas.json build profiles on init ([5c13146](https://github.com/better-update/better-update/commit/5c13146bcc71919e79d0a62472ab45bff7d01a64)) - by @trancong12102

## [0.37.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.36.2...@better-update/cli@0.37.0) (2026-06-17)

### Features

* **cli:** enrich credential picker labels with type, dates, and team names ([72ded1c](https://github.com/better-update/better-update/commit/72ded1cf5fd0c24b86197ee56f2d0fd5b6d0606d)) - by @trancong12102

## [0.36.2](https://github.com/better-update/better-update/compare/@better-update/cli@0.36.1...@better-update/cli@0.36.2) (2026-06-11)

**Note:** Version bump only for package @better-update/cli

## [0.36.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.36.0...@better-update/cli@0.36.1) (2026-06-11)

**Note:** Version bump only for package @better-update/cli

## [0.36.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.35.1...@better-update/cli@0.36.0) (2026-06-10)

### Features

* **cli:** mirror EAS build-tools step-for-step in the native build pipeline ([305eb79](https://github.com/better-update/better-update/commit/305eb79bcdd38b8f5be8818ea8c6a1fd3462fa26)) - by @trancong12102

## [0.35.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.35.0...@better-update/cli@0.35.1) (2026-06-10)

### Bug Fixes

* **cli:** route Expo.plist channel injection through the plist interop shim ([c697abe](https://github.com/better-update/better-update/commit/c697abe432a6889d7f83843a68000bb35f2336e1)) - by @trancong12102

## [0.35.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.34.0...@better-update/cli@0.35.0) (2026-06-10)

### Features

* **cli:** let users choose the vault unlock duration ([3713d74](https://github.com/better-update/better-update/commit/3713d74b58c2ab981e951e275d65f557e8fbf155)) - by @trancong12102
* **cli:** make eas.json the single config file and bake the update channel at build time ([656c422](https://github.com/better-update/better-update/commit/656c422f4fc5845e7de52a6abfab375125249950)) - by @trancong12102

## [0.34.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.33.2...@better-update/cli@0.34.0) (2026-06-10)

### Features

* **cli:** report which env vars were pulled from the server ([080557e](https://github.com/better-update/better-update/commit/080557e6e0e9fa4f0cef0eaf80cc2c2f2a222a19)) - by @trancong12102
* **vault:** bind IAM lifecycle to credential-vault recipients ([f15b1e4](https://github.com/better-update/better-update/commit/f15b1e46dc4fa192dd4b2d688fcb7ffb9279de0b)) - by @trancong12102

### Bug Fixes

* **cli:** pull remote env vars before evaluating Expo config during build ([714a869](https://github.com/better-update/better-update/commit/714a869cb7f4468b3b04dea944f482710d1a1844)) - by @trancong12102

## [0.33.2](https://github.com/better-update/better-update/compare/@better-update/cli@0.33.1...@better-update/cli@0.33.2) (2026-06-10)

### Bug Fixes

* **cli:** record Apple team name when creating APNs keys via Apple ID ([7225136](https://github.com/better-update/better-update/commit/722513680093ddb634e431b40925ef877ec42981)) - by @trancong12102

## [0.33.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.33.0...@better-update/cli@0.33.1) (2026-06-09)

**Note:** Version bump only for package @better-update/cli

## [0.33.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.32.0...@better-update/cli@0.33.0) (2026-06-08)

### Features

* **credentials:** create & revoke APNs push keys via Apple ID ([06e6503](https://github.com/better-update/better-update/commit/06e65032a5d54131321478a78798e95ef9fe977b)) - by @trancong12102

## [0.32.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.31.1...@better-update/cli@0.32.0) (2026-06-08)

### Features

* **devices:** sync device roster with App Store Connect ([5b4e0ca](https://github.com/better-update/better-update/commit/5b4e0ca3f86fa87b99b151cccd2e09c2681cebd8)) - by @trancong12102

## [0.31.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.31.0...@better-update/cli@0.31.1) (2026-06-08)

### Bug Fixes

* **devices:** translate invalid appleTeamId to 404 instead of 500 ([6ad96d9](https://github.com/better-update/better-update/commit/6ad96d917e7bab3ec53fbd30d90155f6fdfde290)) - by @trancong12102

## [0.31.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.30.0...@better-update/cli@0.31.0) (2026-06-08)

### Features

* **credentials:** capture & display Google service-account client_id (EAS parity) ([e14e8f7](https://github.com/better-update/better-update/commit/e14e8f70352f542cb2700384e83795f2eff4d72b)) - by @trancong12102

## [0.30.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.29.2...@better-update/cli@0.30.0) (2026-06-08)

### Features

* **credentials:** store & show Android keystore type (JKS/PKCS12) ([20cd16c](https://github.com/better-update/better-update/commit/20cd16cf3ac9cc5f1e9acec9cddfb5dbef851a8e)) - by @trancong12102

## [0.29.2](https://github.com/better-update/better-update/compare/@better-update/cli@0.29.1...@better-update/cli@0.29.2) (2026-06-08)

### Bug Fixes

* **credentials:** extract & store Android keystore SHA-1/SHA-256 fingerprints on upload ([c639682](https://github.com/better-update/better-update/commit/c639682de0e7a950f6b52a024582778208430f76)) - by @trancong12102

## [0.29.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.29.0...@better-update/cli@0.29.1) (2026-06-05)

### Bug Fixes

* **cli:** reuse cached vault key for write/seal operations after unlock ([119b93b](https://github.com/better-update/better-update/commit/119b93b85c8ea2a59e20d2094e0830ea1cd8b0c0)) - by @trancong12102
* **credentials:** bind Android keystore to seeded Default group, not a duplicate create ([a9ca514](https://github.com/better-update/better-update/commit/a9ca5149cf49ceb7371a947672df0b111afd51e7)) - by @trancong12102

## [0.29.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.28.1...@better-update/cli@0.29.0) (2026-06-05)

### Features

* **environments:** user-defined environments + built-in dev/preview/production lock ([a647410](https://github.com/better-update/better-update/commit/a647410b7f4865c2a797f0b8c5d04add0b74fa96)) - by @trancong12102

## [0.28.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.28.0...@better-update/cli@0.28.1) (2026-06-05)

**Note:** Version bump only for package @better-update/cli

## [0.28.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.27.0...@better-update/cli@0.28.0) (2026-06-04)

### ⚠ BREAKING CHANGES

* **authz:** authz model replaced (organization_role/environment_grant dropped,
no migration); api-keys and non-owner members are default-deny until a policy is
attached; member.role is owner|member only. Prod data is wiped before deploy.

### Features

* **authz:** unify better-auth and IAM into a single policy gate ([92a3cf2](https://github.com/better-update/better-update/commit/92a3cf21a461aabb61d84d20ba11e781bcec21aa)) - by @trancong12102

## [0.27.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.26.1...@better-update/cli@0.27.0) (2026-06-03)

### Features

* **server:** add IAM-style authz with roles and per-scope ABAC grants ([a2cfd9c](https://github.com/better-update/better-update/commit/a2cfd9c4ef4f3aa2d69e3542c61074eda85cd54c)) - by @trancong12102

## [0.26.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.26.0...@better-update/cli@0.26.1) (2026-06-03)

**Note:** Version bump only for package @better-update/cli

## [0.26.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.25.0...@better-update/cli@0.26.0) (2026-06-03)

### Features

* **cli:** build generic non-Expo apps (bare RN, KMP, native, custom) ([#12](https://github.com/better-update/better-update/issues/12)) ([2752079](https://github.com/better-update/better-update/commit/2752079d6c7c7b64684e5dc074f7859be6cafd64)) - by @trancong12102

## [0.25.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.24.2...@better-update/cli@0.25.0) (2026-06-02)

### Features

* **cli:** cache unlocked vault key in OS keychain ([3b7544c](https://github.com/better-update/better-update/commit/3b7544c19684a80ddaf5745abfdfff67ff9f0450)) - by @trancong12102

## [0.24.2](https://github.com/better-update/better-update/compare/@better-update/cli@0.24.1...@better-update/cli@0.24.2) (2026-06-02)

**Note:** Version bump only for package @better-update/cli

## [0.24.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.24.0...@better-update/cli@0.24.1) (2026-06-02)

**Note:** Version bump only for package @better-update/cli

## [0.24.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.23.0...@better-update/cli@0.24.0) (2026-06-01)

### Features

* **cli:** --json envelope + --non-interactive contract across every command ([0d2be64](https://github.com/better-update/better-update/commit/0d2be64fd3efaaed272ff51f86a8e9290d4d178d)) - by @trancong12102
* **cli:** bsdiff publish pipeline + embedded-upload + runtime-version/fingerprint + code-signing render + configure ([e88d52a](https://github.com/better-update/better-update/commit/e88d52af82915cb57d18841f067069b4ea455e9f)) - by @trancong12102
* **cli:** make credentials & env vault build-system-agnostic ([72df672](https://github.com/better-update/better-update/commit/72df672574f06a54927b4218556d75205f657b6c)) - by @trancong12102
* **ota:** server-side signature policy, bundle-diffing hardening, self-verify harness ([6caca42](https://github.com/better-update/better-update/commit/6caca42031007cdffb7bd4e86896c1c4a82d16d1)) - by @trancong12102
* **server:** add clock-skew guard, scope-key + signed-update recency invariant ([ae0eec5](https://github.com/better-update/better-update/commit/ae0eec571e0216b420aea77ac32acf389186df63)) - by @trancong12102

### Bug Fixes

* **cli:** fingerprint generate/compare compatibility (@expo/fingerprint >=0.13 + citty) ([552e6f1](https://github.com/better-update/better-update/commit/552e6f164d493bb39e529bda20d32f8c20b687fe)) - by @trancong12102
* **lint:** use default node:path import for oxlint 1.67 import-style ([3983aba](https://github.com/better-update/better-update/commit/3983aba521b86b54813c7756b99ed4d8ef39627e)) - by @trancong12102

## [0.23.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.22.1...@better-update/cli@0.23.0) (2026-05-28)

### ⚠ BREAKING CHANGES

* **env-vars:** migration 0049 recreates env_vars without a plaintext value
column; existing env var data is dropped and must be re-set via the CLI.
* **env-vars:** env vars are keyed by (scope, key, environment) with a
per-environment value; existing rows are recreated empty (no data migration).

### Features

* **env-vars:** end-to-end encrypt + version environment variables ([#9](https://github.com/better-update/better-update/issues/9)) ([7062a44](https://github.com/better-update/better-update/commit/7062a4448d8640bdcc41de7d2dcf86cb8259662a)) - by @trancong12102
* **env-vars:** scope env var uniqueness to (key, environment) ([8394cab](https://github.com/better-update/better-update/commit/8394cab2aee4d97f9146a439e09096ba5ab0ef48)) - by @trancong12102

### Bug Fixes

* **cli:** point identity create hint to the right next step (init vs grant) ([0ad31da](https://github.com/better-update/better-update/commit/0ad31daf72203310fa2cd9812d706b434d2fa8cc)) - by @trancong12102

## [0.22.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.22.0...@better-update/cli@0.22.1) (2026-05-27)

### Bug Fixes

* **cli:** close login callback server cleanly and keep success tab open ([a875b6e](https://github.com/better-update/better-update/commit/a875b6e8605fb6c1c78fcd2de4824a286c36f8be)) - by @trancong12102

## [0.22.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.21.0...@better-update/cli@0.22.0) (2026-05-27)

### Features

* **auth:** authenticate the CLI with Better Auth sessions ([61444d2](https://github.com/better-update/better-update/commit/61444d28ad50acf60d37877f7ccb10b38c33df0f)) - by @trancong12102

## [0.21.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.20.0...@better-update/cli@0.21.0) (2026-05-21)

### Features

* client-side E2E encrypted credential vault ([6e36671](https://github.com/better-update/better-update/commit/6e3667168e57a90a422b389f3e6337a13f8dddc4)) - by @trancong12102

## [0.20.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.19.1...@better-update/cli@0.20.0) (2026-05-19)

### Features

* **cli:** support EAS development builds (developmentClient + withoutCredentials) ([9217b73](https://github.com/better-update/better-update/commit/9217b73ea20c1fe4071ca25572c58f7c2ca51c74)) - by @trancong12102
* store submissions, iOS app metadata, credentials EAS-parity rework ([4198f66](https://github.com/better-update/better-update/commit/4198f66c7171ba065c2712e0d0007a6166d4983e)) - by @trancong12102

## [0.19.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.19.0...@better-update/cli@0.19.1) (2026-05-19)

### Bug Fixes

* **cli:** merge eas.json profile.env into build/upload envVars ([c0993a4](https://github.com/better-update/better-update/commit/c0993a4c4d63c79965443131b04d63e98020df10)) - by @trancong12102

## [0.19.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.18.4...@better-update/cli@0.19.0) (2026-05-19)

### Features

* **builds:** mark dirty git working tree on build records ([e5d99cf](https://github.com/better-update/better-update/commit/e5d99cf2c5522ea1de04222849bc7e5c5d444ca5)) - by @trancong12102

## [0.18.4](https://github.com/better-update/better-update/compare/@better-update/cli@0.18.3...@better-update/cli@0.18.4) (2026-05-19)

### Bug Fixes

* **cli:** auto-generate Android keystore in build flow ([56cfe55](https://github.com/better-update/better-update/commit/56cfe55623cbd1ccdff616b08c97cb905d7d98cb)) - by @trancong12102

## [0.18.3](https://github.com/better-update/better-update/compare/@better-update/cli@0.18.2...@better-update/cli@0.18.3) (2026-05-19)

### Bug Fixes

* **cli:** retry transient HTTP errors on all API calls ([76883f6](https://github.com/better-update/better-update/commit/76883f6a2f18f9447cbc06f7cd751e9563d409fa)) - by @trancong12102

## [0.18.2](https://github.com/better-update/better-update/compare/@better-update/cli@0.18.1...@better-update/cli@0.18.2) (2026-05-19)

### Bug Fixes

* **cli:** git init staging dir so prepare scripts find a repo ([bacb09c](https://github.com/better-update/better-update/commit/bacb09c7cf78d88296de59edbc4c1606827eb783)) - by @trancong12102

## [0.18.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.18.0...@better-update/cli@0.18.1) (2026-05-19)

### Bug Fixes

* **cli:** chmod +x node-pty spawn-helper to survive bun global install ([97e72d5](https://github.com/better-update/better-update/commit/97e72d510dae4c734e9f8e39212b46660ea64eeb)) - by @trancong12102

## [0.18.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.17.0...@better-update/cli@0.18.0) (2026-05-19)

### Features

* android multi credential sets resolvable by build profile ([7e71890](https://github.com/better-update/better-update/commit/7e718901a77df5bb180417a459870acb5751a212)) - by @trancong12102
* dashboard parity wave (fingerprints, env vars, build audience, update detail) ([d9930d7](https://github.com/better-update/better-update/commit/d9930d7575f435c120e153237dcee7f35b191d57)) - by @trancong12102

## [0.17.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.16.0...@better-update/cli@0.17.0) (2026-05-18)

### Features

* **cli:** isolate native builds in staging tmpdir (EAS-style) ([da8bcb4](https://github.com/better-update/better-update/commit/da8bcb4dc9985b7004bcf72d2757891a82509c63)) - by @trancong12102

## [0.16.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.15.4...@better-update/cli@0.16.0) (2026-05-18)

### Features

* **cli:** style warnings yellow + forward sub-CLI output via PTY ([b58481b](https://github.com/better-update/better-update/commit/b58481b9697740b38444102c3ae7e1b85a44b539)) - by @trancong12102

## [0.15.4](https://github.com/better-update/better-update/compare/@better-update/cli@0.15.3...@better-update/cli@0.15.4) (2026-05-18)

### Bug Fixes

* **cli:** use Xcode 15.3+ ExportOptions.plist method names ([8444d28](https://github.com/better-update/better-update/commit/8444d28d8f67fa763daf6360a06579366decf66e)) - by @trancong12102

## [0.15.3](https://github.com/better-update/better-update/compare/@better-update/cli@0.15.2...@better-update/cli@0.15.3) (2026-05-18)

### Bug Fixes

* **cli:** ensure credentials per signed iOS target before downloading ([f04b08b](https://github.com/better-update/better-update/commit/f04b08bea9ea5e7dc669cd3a45be187f433efbb7)) - by @trancong12102

## [0.15.2](https://github.com/better-update/better-update/compare/@better-update/cli@0.15.1...@better-update/cli@0.15.2) (2026-05-18)

### Bug Fixes

* **cli:** upsert iOS bundle config so cert-deletion doesn't strand setup ([6b17b6c](https://github.com/better-update/better-update/commit/6b17b6c9b2ab797f3c5e8e7f193baa60228d4a96)) - by @trancong12102

## [0.15.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.15.0...@better-update/cli@0.15.1) (2026-05-18)

### Bug Fixes

* **server,cli:** fall back to org+team ASC key when bundle config has none bound ([41671aa](https://github.com/better-update/better-update/commit/41671aaed30332a133138b47dac5e4d9311030ac)) - by @trancong12102

## [0.15.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.14.3...@better-update/cli@0.15.0) (2026-05-18)

### Features

* **cli:** unblock multi-target iOS builds with per-target signing + auto-provision ([b8af83b](https://github.com/better-update/better-update/commit/b8af83be500cfaca7a2532a5160afe74e6fa914a)) - by @trancong12102

## [0.14.3](https://github.com/better-update/better-update/compare/@better-update/cli@0.14.2...@better-update/cli@0.14.3) (2026-05-18)

### Bug Fixes

* **cli:** unwrap @expo/plist default export for Node ESM ([a4f54b6](https://github.com/better-update/better-update/commit/a4f54b6b6cb425578202c1cc2f2d32dfe329e2d1)) - by @trancong12102

## [0.14.2](https://github.com/better-update/better-update/compare/@better-update/cli@0.14.1...@better-update/cli@0.14.2) (2026-05-18)

### Bug Fixes

* **cli:** use apple_teams UUID when binding iOS bundle config ([fe552d3](https://github.com/better-update/better-update/commit/fe552d30f25b3a531a15b60c2e0d1b7aa1f92e4a)) - by @trancong12102

## [0.14.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.14.0...@better-update/cli@0.14.1) (2026-05-18)

### Bug Fixes

* **cli:** handle null cert subject fields when parsing Apple p12 ([5d3fd72](https://github.com/better-update/better-update/commit/5d3fd729e9c45843a78d40d13987558ca843a335)) - by @trancong12102

## [0.14.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.13.1...@better-update/cli@0.14.0) (2026-05-18)

### Features

* **cli:** type-to-filter App Store Connect provider picker ([ae0fda6](https://github.com/better-update/better-update/commit/ae0fda6babf38297b39e158c71b3176acc9c807a)) - by @trancong12102

## [0.13.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.13.0...@better-update/cli@0.13.1) (2026-05-18)

### Bug Fixes

* **cli:** stop persisting Apple team so a wrong pick is recoverable ([40105a4](https://github.com/better-update/better-update/commit/40105a4f24754e1185798145cc830ec2897b31b1)) - by @trancong12102

## [0.13.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.12.1...@better-update/cli@0.13.0) (2026-05-18)

### Features

* **cli:** pick/revoke existing iOS distribution cert in Apple ID flow ([c72855f](https://github.com/better-update/better-update/commit/c72855f53570b867b28dc7b66f60b99da6d3453f)) - by @trancong12102

## [0.12.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.12.0...@better-update/cli@0.12.1) (2026-05-18)

### Bug Fixes

* **cli:** default-import @expo/apple-utils to avoid ESM/CJS interop crash ([84024ae](https://github.com/better-update/better-update/commit/84024ae76452d2446ef312ad4773592dd48d7954)) - by @trancong12102

## [0.12.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.11.0...@better-update/cli@0.12.0) (2026-05-18)

### Features

* **cli:** add Apple ID iOS credentials flow + env lookup-by-key + interactive publish picker ([4dd34d3](https://github.com/better-update/better-update/commit/4dd34d3895ea8613eb4f2a9cd03f07001bea0b67)) - by @trancong12102

## [0.11.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.10.1...@better-update/cli@0.11.0) (2026-05-18)

### Features

* **env-vars:** rewrite to EAS-style multi-env + org-scoped vars ([ddd0995](https://github.com/better-update/better-update/commit/ddd099505d513f73b3b93a339fa64b4be819737c)) - by @trancong12102

## [0.10.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.10.0...@better-update/cli@0.10.1) (2026-05-15)

**Note:** Version bump only for package @better-update/cli

## [0.10.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.9.0...@better-update/cli@0.10.0) (2026-05-13)

### Features

* **cli:** add credentials download + configure --rebind for EAS parity ([c3f95e5](https://github.com/better-update/better-update/commit/c3f95e50a65242548d54881f962c5ed330543eb2)) - by @trancong12102
* **cli:** add credentials manager wizard + EAS-parity flags ([2ca4146](https://github.com/better-update/better-update/commit/2ca4146454d56342ef30c28d70257606f216aac5)) - by @trancong12102
* **cli:** add provisioning refresh, update revert, EAS-parity manager setups ([a9b79ae](https://github.com/better-update/better-update/commit/a9b79ae1c3fe9539edab2154503524f965a86824)) - by @trancong12102
* **cli:** add update configure, credentials remove wizard, push-key guided generate ([ec78a34](https://github.com/better-update/better-update/commit/ec78a34e5f9bbcf01422606496f9e9818236069c)) - by @trancong12102
* **cli:** close EAS-parity gaps in credentials revoke, keystore download, FCM V1 binding ([10bcb2d](https://github.com/better-update/better-update/commit/10bcb2da7d92f87ce26e1b27590dc0a6445ca417)) - by @trancong12102
* **cli:** fill EAS-parity gaps in env, update, channels, builds + UX polish ([af9f89c](https://github.com/better-update/better-update/commit/af9f89cca0c35da5191919438dd6247e2514c075)) - by @trancong12102
* **cli:** fill remaining EAS-parity gaps in build, credentials, update ([ea80a9d](https://github.com/better-update/better-update/commit/ea80a9d72fb0d2ccd6b045d6ae819a77deb40cd8)) - by @trancong12102
* **cli:** fill remaining EAS-parity gaps in channels, update, credentials ([e9110d4](https://github.com/better-update/better-update/commit/e9110d44cdf15a38b03cbc9271b5444f966b5cf5)) - by @trancong12102
* fill EAS CLI parity gaps (P0/P1) for builds, env, credentials, devices ([6b6b12d](https://github.com/better-update/better-update/commit/6b6b12d4ed7d1aa02f13a0de91379e3e249d2fd2)) - by @trancong12102
* move build credential generation client-side and expand CLI surface ([d1ee3b2](https://github.com/better-update/better-update/commit/d1ee3b227708cf92585070749800ce905d21e7a0)) - by @trancong12102

## [0.9.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.8.2...@better-update/cli@0.9.0) (2026-05-07)

### Features

* **cli:** support app.config.{ts,js,json} via @expo/config ([e0e7b35](https://github.com/better-update/better-update/commit/e0e7b35b16e5c42240da565efcd7ac8d7ecd1540)) - by @trancong12102
* **cli:** warn user when a newer version is available ([8981596](https://github.com/better-update/better-update/commit/8981596c150f107c33509df1f7d0ee9e815f159c)) - by @trancong12102

### Bug Fixes

* **cli:** address Codex review feedback on expo config flow ([c999654](https://github.com/better-update/better-update/commit/c99965470feec2eb2ebf70b98efa7652e25fb8e5)) - by @trancong12102
* **cli:** address PR review findings on version notifier ([bdd2658](https://github.com/better-update/better-update/commit/bdd26586257ec8f72c1245279fa93526daa51ee9)) - by @trancong12102
* **cli:** address review findings + repair e2e fixture install ([8b1cee0](https://github.com/better-update/better-update/commit/8b1cee06c268f987c6e21d7de153ab9d48f90914)) - by @trancong12102

## [0.8.2](https://github.com/better-update/better-update/compare/@better-update/cli@0.8.1...@better-update/cli@0.8.2) (2026-05-07)

### Bug Fixes

* **cli:** point default base URL to better-update.dev ([13f0d4c](https://github.com/better-update/better-update/commit/13f0d4c06d7ec973f19c91fcc89bfb058a8aca69)) - by @trancong12102

## [0.8.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.8.0...@better-update/cli@0.8.1) (2026-05-07)

### Bug Fixes

* **cli:** await local callback server listen before reading port ([927ae08](https://github.com/better-update/better-update/commit/927ae084850b2ee5d7fde7551e4cd487e67527c5)) - by @trancong12102

## [0.8.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.7.1...@better-update/cli@0.8.0) (2026-05-07)

### Features

* page-numbered pagination with sort across list endpoints ([ff90874](https://github.com/better-update/better-update/commit/ff90874474fb138e9aed36294de2029abce94d7a)) - by @trancong12102

## [0.7.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.7.0...@better-update/cli@0.7.1) (2026-05-06)

### Bug Fixes

* **web:** harden route error handling and drop route loaders ([72808c1](https://github.com/better-update/better-update/commit/72808c17fbae3753e6f8252c626933af07d79f2f)) - by @trancong12102

## [0.7.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.6.4...@better-update/cli@0.7.0) (2026-05-06)

### ⚠ BREAKING CHANGES

* **web:** server env vars ACCOUNTS_URL and CONSOLE_URL are
replaced by WEB_URL. CLI config key accountsUrl and env
BETTER_UPDATE_ACCOUNTS_URL are replaced by webUrl and
BETTER_UPDATE_WEB_URL.

### Features

* cursor pagination, FTS search, and compatibility-matrix refactor ([b03ac24](https://github.com/better-update/better-update/commit/b03ac24288274621a035b069c413194f0a179441)) - by @trancong12102

### Bug Fixes

* **cli:** use path.join for credentials temp paths ([b195705](https://github.com/better-update/better-update/commit/b1957050f666a5229f6e01d9c7e36da71d3c405f)) - by @trancong12102

### Code Refactoring

* **web:** merge accounts + dashboard into apps/web TanStack Start SSR ([98c4e10](https://github.com/better-update/better-update/commit/98c4e10b7040f60f0a909145fc320f2bf1355907)) - by @trancong12102

## [0.6.4](https://github.com/better-update/better-update/compare/@better-update/cli@0.6.3...@better-update/cli@0.6.4) (2026-04-22)

### Bug Fixes

* **cli:** show real package version instead of hardcoded 0.1.0 ([70a24e8](https://github.com/better-update/better-update/commit/70a24e8fee6f8dd279fd18ebf0f7993176b2ad85)) - by @trancong12102

## [0.6.3](https://github.com/better-update/better-update/compare/@better-update/cli@0.6.2...@better-update/cli@0.6.3) (2026-04-22)

**Note:** Version bump only for package @better-update/cli

## [0.6.2](https://github.com/better-update/better-update/compare/@better-update/cli@0.6.1...@better-update/cli@0.6.2) (2026-04-22)

### Bug Fixes

* **cli:** point bin/main/exports at .mjs to match tsdown output ([11b131c](https://github.com/better-update/better-update/commit/11b131caff0fcb0cee082232674aa4aff35ddb6d)) - by @trancong12102

## [0.6.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.6.0...@better-update/cli@0.6.1) (2026-04-22)

**Note:** Version bump only for package @better-update/cli

## [0.6.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.5.0...@better-update/cli@0.6.0) (2026-04-22)

### Features

* **cli:** add `builds upload` for push-only flow ([a5ff2a8](https://github.com/better-update/better-update/commit/a5ff2a8260dc4ee948da1121c667f8b07b5fa501)) - by @trancong12102

## [0.5.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.4.1...@better-update/cli@0.5.0) (2026-04-22)

### Features

* **apps:** add repository metadata to app manifests ([c9cd84b](https://github.com/better-update/better-update/commit/c9cd84b8dd8c0f57f262d92b76cc19aa4fcdf6d9)) - by @trancong12102

## [0.4.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.4.0...@better-update/cli@0.4.1) (2026-04-22)

**Note:** Version bump only for package @better-update/cli

## [0.4.0](https://github.com/better-update/better-update/compare/@better-update/cli@0.3.2...@better-update/cli@0.4.0) (2026-04-22)

### Features

* **accounts:** github-only login redesign + dashboard→console split cleanup ([121f822](https://github.com/better-update/better-update/commit/121f822bcfd9e379d23d4d6b3e5c01849cf625d1)) - by @trancong12102

## [0.3.2](https://github.com/better-update/better-update/compare/@better-update/cli@0.3.1...@better-update/cli@0.3.2) (2026-04-21)

### Bug Fixes

* **cli:** drop prepublishOnly hook and move workspace deps to devDependencies ([61b504b](https://github.com/better-update/better-update/commit/61b504b6ea3affae9ed38b8150d63b1c4a06fa06)) - by @trancong12102

## [0.3.1](https://github.com/better-update/better-update/compare/@better-update/cli@0.3.0...@better-update/cli@0.3.1) (2026-04-21)

**Note:** Version bump only for package @better-update/cli

## 0.3.0 (2026-04-21)

### Features

* add CLI build command for local native iOS/Android builds ([97a3e73](https://github.com/better-update/better-update/commit/97a3e73501f120118e44087f2359696c5a913c9d)) - by @
* add CLI package for project, credential, and env management ([07c0ff7](https://github.com/better-update/better-update/commit/07c0ff75d55f88bae94e4760625013b070896f36)) - by @
* add CLI update publish command ([5f4268a](https://github.com/better-update/better-update/commit/5f4268a90bacb8a231bbc98ca92bd70452bcf02c)) - by @
* **cli,server,dashboard:** close EAS Update feature gaps ([#4](https://github.com/better-update/better-update/issues/4), [#6](https://github.com/better-update/better-update/issues/6), [#7](https://github.com/better-update/better-update/issues/7), [#2](https://github.com/better-update/better-update/issues/2)) ([ecdc224](https://github.com/better-update/better-update/commit/ecdc22423f4117ab27ddac15e175329bf50c1031)) - by @
* **cli,server:** integrate EAS CLI libraries, Apple auto-provisioning, and content-type-namespaced asset hashing ([ff3d881](https://github.com/better-update/better-update/commit/ff3d8812a27387e2331cc9e01741f4c01195e31a)) - by @
* **cli:** add --rollout-percentage to update publish + schema-validated args ([e656e75](https://github.com/better-update/better-update/commit/e656e75685e4fe8f872d7495325f1bd8d6534cc8)) - by @
* **cli:** add Android keystore certificate expiry validation ([78f3e46](https://github.com/better-update/better-update/commit/78f3e460e394632a0a39a6e3b5d7779b2dcd174d)) - by @
* **cli:** add Apple App Store Connect provider selection ([0cd1894](https://github.com/better-update/better-update/commit/0cd189454eeed653826867411102b993d1fc1c9f)) - by @
* **cli:** add full CLI coverage for all API groups ([9e05b10](https://github.com/better-update/better-update/commit/9e05b10152d27c9617288a0c182678aaec9d4864)) - by @
* **repo:** add rollback-to-embedded flows ([f5fe1c4](https://github.com/better-update/better-update/commit/f5fe1c439ad7424dc671d84a7b81721e9b6976ad)) - by @
* **repo:** add update lifecycle and credential flows ([f55cf5d](https://github.com/better-update/better-update/commit/f55cf5dea7874540fef6c9620ab8ced7c78e872f)) - by @
* **repo:** expand build management coverage and dashboard details ([96d8d11](https://github.com/better-update/better-update/commit/96d8d11c41a171d67a3dad82d936c924a3e614c7)) - by @
* **repo:** switch uploads to direct r2 flow ([736e7f1](https://github.com/better-update/better-update/commit/736e7f17d887a773b35038119981b31195b4f510)) - by @
* **server,cli:** add build-credentials resolver with roster-hash gated profile regen ([e3a42f8](https://github.com/better-update/better-update/commit/e3a42f86eb7dfd6ec20edeafae6e1aae9c5f76ad)) - by @

### Bug Fixes

* **cli:** defer api client auth and repair e2e harness ([77de9db](https://github.com/better-update/better-update/commit/77de9db2a93facbfbdb859fe65b5307d1f56a29e)) - by @
* **dashboard:** remove build upload UI and restrict uploads to CLI only ([278b011](https://github.com/better-update/better-update/commit/278b0117945a6b766171df0a74d1443b0710ab10)) - by @
* **repo:** add knip dead code detection, fix timing-safe HMAC verification ([ef3e3b6](https://github.com/better-update/better-update/commit/ef3e3b6c6d936e85346ed2b0f53941e92cc8d226)) - by @
* **repo:** harden update publish and republish flows ([5b2a7b7](https://github.com/better-update/better-update/commit/5b2a7b7dc164baf29bbe54db83174f3a1f09b503)) - by @
* **repo:** stream update artifacts and enable signed promote flows ([4ed09f1](https://github.com/better-update/better-update/commit/4ed09f15909e44a68e597a28d00c7b0825448211)) - by @

## 0.2.0 (2026-04-21)

### Features

* add CLI build command for local native iOS/Android builds ([97a3e73](https://github.com/better-update/better-update/commit/97a3e73501f120118e44087f2359696c5a913c9d)) - by @trancong12102
* add CLI package for project, credential, and env management ([07c0ff7](https://github.com/better-update/better-update/commit/07c0ff75d55f88bae94e4760625013b070896f36)) - by @trancong12102
* add CLI update publish command ([5f4268a](https://github.com/better-update/better-update/commit/5f4268a90bacb8a231bbc98ca92bd70452bcf02c)) - by @trancong12102
* **cli,server,dashboard:** close EAS Update feature gaps ([#4](https://github.com/better-update/better-update/issues/4), [#6](https://github.com/better-update/better-update/issues/6), [#7](https://github.com/better-update/better-update/issues/7), [#2](https://github.com/better-update/better-update/issues/2)) ([ecdc224](https://github.com/better-update/better-update/commit/ecdc22423f4117ab27ddac15e175329bf50c1031)) - by @trancong12102
* **cli,server:** integrate EAS CLI libraries, Apple auto-provisioning, and content-type-namespaced asset hashing ([ff3d881](https://github.com/better-update/better-update/commit/ff3d8812a27387e2331cc9e01741f4c01195e31a)) - by @trancong12102
* **cli:** add --rollout-percentage to update publish + schema-validated args ([e656e75](https://github.com/better-update/better-update/commit/e656e75685e4fe8f872d7495325f1bd8d6534cc8)) - by @trancong12102
* **cli:** add Android keystore certificate expiry validation ([78f3e46](https://github.com/better-update/better-update/commit/78f3e460e394632a0a39a6e3b5d7779b2dcd174d)) - by @trancong12102
* **cli:** add Apple App Store Connect provider selection ([0cd1894](https://github.com/better-update/better-update/commit/0cd189454eeed653826867411102b993d1fc1c9f)) - by @trancong12102
* **cli:** add full CLI coverage for all API groups ([9e05b10](https://github.com/better-update/better-update/commit/9e05b10152d27c9617288a0c182678aaec9d4864)) - by @trancong12102
* **repo:** add rollback-to-embedded flows ([f5fe1c4](https://github.com/better-update/better-update/commit/f5fe1c439ad7424dc671d84a7b81721e9b6976ad)) - by @trancong12102
* **repo:** add update lifecycle and credential flows ([f55cf5d](https://github.com/better-update/better-update/commit/f55cf5dea7874540fef6c9620ab8ced7c78e872f)) - by @trancong12102
* **repo:** expand build management coverage and dashboard details ([96d8d11](https://github.com/better-update/better-update/commit/96d8d11c41a171d67a3dad82d936c924a3e614c7)) - by @trancong12102
* **repo:** switch uploads to direct r2 flow ([736e7f1](https://github.com/better-update/better-update/commit/736e7f17d887a773b35038119981b31195b4f510)) - by @trancong12102
* **server,cli:** add build-credentials resolver with roster-hash gated profile regen ([e3a42f8](https://github.com/better-update/better-update/commit/e3a42f86eb7dfd6ec20edeafae6e1aae9c5f76ad)) - by @trancong12102

### Bug Fixes

* **cli:** defer api client auth and repair e2e harness ([77de9db](https://github.com/better-update/better-update/commit/77de9db2a93facbfbdb859fe65b5307d1f56a29e)) - by @trancong12102
* **dashboard:** remove build upload UI and restrict uploads to CLI only ([278b011](https://github.com/better-update/better-update/commit/278b0117945a6b766171df0a74d1443b0710ab10)) - by @trancong12102
* **repo:** add knip dead code detection, fix timing-safe HMAC verification ([ef3e3b6](https://github.com/better-update/better-update/commit/ef3e3b6c6d936e85346ed2b0f53941e92cc8d226)) - by @trancong12102
* **repo:** harden update publish and republish flows ([5b2a7b7](https://github.com/better-update/better-update/commit/5b2a7b7dc164baf29bbe54db83174f3a1f09b503)) - by @trancong12102
* **repo:** stream update artifacts and enable signed promote flows ([4ed09f1](https://github.com/better-update/better-update/commit/4ed09f15909e44a68e597a28d00c7b0825448211)) - by @trancong12102
