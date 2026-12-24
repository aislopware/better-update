# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [0.73.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fserver%400.72.3...%40better-update%2Fserver%400.73.0) (2026-12-24)

### ⚠ BREAKING CHANGES

* **server:** a branch served by a protected channel is protected too. Developers and developer
  robots can no longer publish to it, republish to it, or upload source maps for its updates.
* **server:** a CLI login has its own session. Everyone runs `better-update login` once, and a
  browser token or a copied auth.json no longer works in CI.
* **server:** a rollout can be changed only on the update that devices receive now.
* **server:** an asset upload must send contentChecksum, and its hash must match the content.
* **server:** an environment cannot be renamed while variables use it, because the rename made
  their values unreadable.
* **server:** only an organization admin or owner can delete a credential shared with all
  projects.
* **server:** only an owner or a superadmin can remove an admin, and a new account needs an
  email address that its provider has verified.
* **server:** reading branches, channels and updates needs Reporter on the project.
* **server:** the id in a signed manifest is the id of the update, so promoting a signed update
  needs a new signature.
* **server:** the raw /api/auth/organization/* routes that change members and invitations
  answer 404. Use /api/invitations, /api/members and /api/organization.
* **server:** the server refuses CLI 0.82.1 and older.
* **server:** vault access needs Developer or higher on a project, or an organization admin.

### Bug Fixes

* **server:** close raw organization routes and give CLI logins their own session ([bd933a5](https://github.com/aislopware/better-update/commit/bd933a5829b1a99201992bee84674af7699b5f38))
* **server:** make publishing, promotion and rollouts safe ([430ec27](https://github.com/aislopware/better-update/commit/430ec27b692ac14c5786d37872e3230f0676ecfd))
* **server:** protect vault access and shared credentials ([efed7f9](https://github.com/aislopware/better-update/commit/efed7f90982f446e2390b0a7a690c68977c8e482))
* **server:** repair builds, desktop feeds, devices and submissions ([36d9475](https://github.com/aislopware/better-update/commit/36d9475d8a51931751c3df3b8d2ed67afdb449d3))

### Performance Improvements

* **server:** add indexes and clean up stored data ([b201727](https://github.com/aislopware/better-update/commit/b201727596acf2458ccfa0966604c4d364b0183a))

## [0.72.3](https://github.com/aislopware/better-update/compare/%40better-update%2Fserver%400.72.2...%40better-update%2Fserver%400.72.3) (2026-12-02)

### Performance Improvements

* **server:** read the manifest route from the nearest D1 replica ([6b8e506](https://github.com/aislopware/better-update/commit/6b8e50646cb850c4bd1eecafe1980609bb360bee))

## [0.72.2](https://github.com/aislopware/better-update/compare/%40better-update%2Fserver%400.72.1...%40better-update%2Fserver%400.72.2) (2026-12-01)

### Bug Fixes

* **server:** leave the CLI's patch-base fetch out of download analytics ([8e317af](https://github.com/aislopware/better-update/commit/8e317af315cdfffa6d54fa677ee76692b7dc4000))

## [0.72.1](https://github.com/aislopware/better-update/compare/%40better-update%2Fserver%400.72.0...%40better-update%2Fserver%400.72.1) (2026-12-01)

### Bug Fixes

* **server:** cancel a patch body that arrives after the read budget ([ba49cb6](https://github.com/aislopware/better-update/commit/ba49cb67ff200e4b5f47687b3b7ccdd9e5be5700))
* **server:** fall back to the full bundle on patch failure, keep fallbacks out of cache ([60bb5d0](https://github.com/aislopware/better-update/commit/60bb5d0522cd4c13bb287d534574ba2c14e14449))
* **server:** keep the bundle route on the primary and cache fallbacks briefly ([8469d0b](https://github.com/aislopware/better-update/commit/8469d0b95bce47e8764649e8066abc4a04ca6a13))
* **server:** key the manifest cache by channel id ([2bb1621](https://github.com/aislopware/better-update/commit/2bb1621438bfb112aa745f6aaf29758fb9f62cdb))
* **server:** purge deleted bundles again after in-flight responses land ([08f09d2](https://github.com/aislopware/better-update/commit/08f09d249acc1de54d678c0014174a5a6bd99d3c))
* **server:** refuse manifests and runtime versions a device cannot load ([be432d1](https://github.com/aislopware/better-update/commit/be432d1b1f68498ed9a42d375cc243cbf162d75f))
* **server:** retire a replaced embedded baseline instead of serving it ([eaaff5a](https://github.com/aislopware/better-update/commit/eaaff5aedb19dbdc1d31274a273336df32113ab8))
* **server:** start manifest sessions on the primary ([3c8cb48](https://github.com/aislopware/better-update/commit/3c8cb48e2d2659da09954d35b0608adaf9e41168))

### Performance Improvements

* **server:** cut manifest round trips and make D1 replicas safe to enable ([40a97ab](https://github.com/aislopware/better-update/commit/40a97ab319e8342adc13161d27e49b7ab708b2b0))
* **server:** read the bundle route from the nearest D1 replica ([014c700](https://github.com/aislopware/better-update/commit/014c7008a02e06dd7e7f237c7b1536090c9619ab))
* **server:** stop better-auth introspecting the schema on every request ([94b9097](https://github.com/aislopware/better-update/commit/94b90971e31c4c083809bf5bb459efa57b52366f))

## [0.72.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fserver%400.71.0...%40better-update%2Fserver%400.72.0) (2026-11-30)

### Features

* keep a critical desktop release required in electron-updater feeds ([0965d3a](https://github.com/aislopware/better-update/commit/0965d3a9b5508d7d9a3772e408c2a381de2d59e1))
* **server:** serve the newest submitted store build as a mobile store feed ([38a7069](https://github.com/aislopware/better-update/commit/38a706953ac4e58891ccd8cdfa63fe0de2f09544))

## [0.71.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fserver%400.70.1...%40better-update%2Fserver%400.71.0) (2026-11-11)

### Features

* **server:** let a deployment reserve org creation to superadmins ([13fa376](https://github.com/aislopware/better-update/commit/13fa3764e6ee30fb75f54a6e989caf12a2f9867a))

## [0.70.1](https://github.com/aislopware/better-update/compare/%40better-update%2Fserver%400.70.0...%40better-update%2Fserver%400.70.1) (2026-10-30)

**Note:** Version bump only for package @better-update/server

## [0.70.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fserver%400.69.0...%40better-update%2Fserver%400.70.0) (2026-10-07)

### Features

* **server:** serve deb releases as a signed APT repository ([8e9ff22](https://github.com/aislopware/better-update/commit/8e9ff228cdc4a186e86901c09d1bcd669ed0024f))

## [0.69.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fserver%400.68.0...%40better-update%2Fserver%400.69.0) (2026-10-06)

### Features

* count desktop feed checks and downloads ([2907ffd](https://github.com/aislopware/better-update/commit/2907ffdbfbfccf4aa1c68abe9410c519819a3e65))
* make Sparkle binary deltas for macOS releases ([369140c](https://github.com/aislopware/better-update/commit/369140ced5327e26c155d4b31585a88c41b4a9f1))
* serve Windows and Linux desktop builds through the update feeds ([be4fb1e](https://github.com/aislopware/better-update/commit/be4fb1e0e63c2f4f4cd2177c7c4183d759a6ecf5))

## [0.68.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fserver%400.67.2...%40better-update%2Fserver%400.68.0) (2026-10-06)

### Features

* **macos:** ship Developer ID apps through Sparkle, electron-updater and Tauri feeds ([2812157](https://github.com/aislopware/better-update/commit/2812157bf23941fd815df0fdb821b6526cba6682))

## [0.67.2](https://github.com/aislopware/better-update/compare/%40better-update%2Fserver%400.67.1...%40better-update%2Fserver%400.67.2) (2026-10-05)

**Note:** Version bump only for package @better-update/server

## [0.67.1](https://github.com/aislopware/better-update/compare/%40better-update%2Fserver%400.67.0...%40better-update%2Fserver%400.67.1) (2026-09-12)

### Bug Fixes

* **server:** collapse same-user duplicate OAuth accounts in the issuer-drop migration ([23b5120](https://github.com/aislopware/better-update/commit/23b51209048e60f1f27eddb9c057e1b3f6be973a))

## [0.67.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fserver%400.66.0...%40better-update%2Fserver%400.67.0) (2026-09-12)

### ⚠ BREAKING CHANGES

* **cli:** `@better-update/cli` on npm is now a launcher for the
  platform binary packages (macOS arm64 + Linux only, optional dependencies
  must stay enabled); the CLI itself no longer runs under Node.

### Features

* **cli:** ship the CLI as a bun-compiled standalone binary ([6e83cf7](https://github.com/aislopware/better-update/commit/6e83cf7c236d12969b637e5c19aea47d3f6e382f))
* **credentials:** accept individual App Store Connect API keys without an issuer ID ([e83adcf](https://github.com/aislopware/better-update/commit/e83adcf35808a39b7a7a97628ca357f5998de67b))

### Bug Fixes

* **deps:** update every package to latest and drop account.issuer for better-auth 1.7.3 ([422accf](https://github.com/aislopware/better-update/commit/422accf9abf66d9ebe6a2a6799c0e793df9946c5)), closes [#8209](https://github.com/aislopware/better-update/issues/8209)

## [0.66.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.65.2...%40better-update%2Fserver%400.66.0) (2026-09-11)

### Features

* **build:** attach a universal APK to Android App Bundle builds ([621ff9b](https://github.com/better-update/better-update/commit/621ff9b8afe830ecd1062847d8c03b9b47e72a32))

## [0.65.2](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.65.1...%40better-update%2Fserver%400.65.2) (2026-08-29)

**Note:** Version bump only for package @better-update/server

## [0.65.1](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.65.0...%40better-update%2Fserver%400.65.1) (2026-08-29)

### Bug Fixes

* **server:** keep _tag in unified error bodies ([5a55594](https://github.com/better-update/better-update/commit/5a555947792865bab4ba34c09b8923ca2906d2d1))

## [0.65.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.64.1...%40better-update%2Fserver%400.65.0) (2026-08-23)

### Features

* **server:** upgrade to better-auth 1.7 ([f57c0c7](https://github.com/better-update/better-update/commit/f57c0c797217970e41654ce2cd2bc51874e4c5aa))

## [0.64.1](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.64.0...%40better-update%2Fserver%400.64.1) (2026-08-23)

**Note:** Version bump only for package @better-update/server

## [0.64.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.63.0...%40better-update%2Fserver%400.64.0) (2026-08-19)

### Features

* cut over to effect 4.0.0-rc.110 and update every workspace dependency ([3082ecb](https://github.com/better-update/better-update/commit/3082ecb9ff6e6a9b43b23dde30968c2f0956f62d))

## [0.63.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.62.0...%40better-update%2Fserver%400.63.0) (2026-08-18)

### Features

* manage macOS signing certificates as a first-class credential type ([1db1328](https://github.com/better-update/better-update/commit/1db132849d1bab9526cd343b1c4ededbc172979c))

## [0.62.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.61.2...%40better-update%2Fserver%400.62.0) (2026-08-18)

### Features

* track bundle delivery in Analytics Engine and surface read failures ([8907dfa](https://github.com/better-update/better-update/commit/8907dfaabe973894f94fc7954ea90d2224718554))

## [0.61.2](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.61.1...%40better-update%2Fserver%400.61.2) (2026-08-11)

**Note:** Version bump only for package @better-update/server

## [0.61.1](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.61.0...%40better-update%2Fserver%400.61.1) (2026-08-09)

**Note:** Version bump only for package @better-update/server

## [0.61.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.60.0...%40better-update%2Fserver%400.61.0) (2026-08-09)

### Features

* require the Android keystore certificate expiry ([ee219b8](https://github.com/better-update/better-update/commit/ee219b8d188d5ba77be537a280aca337a2beec18))

## [0.60.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.59.1...%40better-update%2Fserver%400.60.0) (2026-08-09)

### Features

* record and surface Android keystore certificate expiry ([ef7b5c4](https://github.com/better-update/better-update/commit/ef7b5c42946a502d2bb1dcf97258984d618a7557))

## [0.59.1](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.59.0...%40better-update%2Fserver%400.59.1) (2026-08-09)

### Bug Fixes

* publish updates by projectId, not the Expo slug ([54b799d](https://github.com/better-update/better-update/commit/54b799da7f27895ff2f0ceb4981ac0c27b407de4))

## [0.59.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.58.1...%40better-update%2Fserver%400.59.0) (2026-08-09)

### Features

* **web:** flag the runtime only one platform ever shipped ([1c2a209](https://github.com/better-update/better-update/commit/1c2a20932965f31a6c95db1d640e2eeb04365b95))
* **web:** give every project row its own month ([38806b3](https://github.com/better-update/better-update/commit/38806b3010c81a6e0ec005910ce9faabe32e3ec1))
* **web:** make an audit row lead to the thing it describes ([dc9fe8e](https://github.com/better-update/better-update/commit/dc9fe8e82b61fb71c0080bdf12c50d1e5cf2cb04))
* **web:** open the dashboard on what shipped, not on four numbers ([6d5903f](https://github.com/better-update/better-update/commit/6d5903f0444f7f0c49396eee417c8f0dd9149564))
* **web:** say which channels serve a branch and when it last shipped ([dcf6aa1](https://github.com/better-update/better-update/commit/dcf6aa1550bbcb00b6a5e0f3d4fb7bff632859f0))

### Bug Fixes

* **seed:** start the rollout channel from the branch it is rolling off ([997ef73](https://github.com/better-update/better-update/commit/997ef73d1a202bc29881a4cba99ca07668391b24))
* **server:** invent the invited-member addresses too ([c28f0a3](https://github.com/better-update/better-update/commit/c28f0a399c5e8c6f313f70febcc42f8505015b5c))
* **server:** seed devices that have been through devices sync ([55da63a](https://github.com/better-update/better-update/commit/55da63acfaa3215aac64e1a2706e12cd27513ba3))
* **server:** stop naming a real person in the dev seed ([ca9893a](https://github.com/better-update/better-update/commit/ca9893a1bedb1a892d3143da99844461dd69b0a4))

## [0.58.1](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.58.0...%40better-update%2Fserver%400.58.1) (2026-08-04)

**Note:** Version bump only for package @better-update/server

## [0.58.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.57.1...%40better-update%2Fserver%400.58.0) (2026-08-03)

### Features

* **devices:** surface Apple-portal sync state as a banner and filter ([1cfb215](https://github.com/better-update/better-update/commit/1cfb2154da569ccaaf6b7fe41f8855435e0c7a84))
* **members:** carry an org-wide all-projects grant on invitations ([f21cf66](https://github.com/better-update/better-update/commit/f21cf66b503b1a2306c8f7ede308771611352947))

## [0.57.1](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.57.0...%40better-update%2Fserver%400.57.1) (2026-07-29)

**Note:** Version bump only for package @better-update/server

## [0.57.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.56.4...%40better-update%2Fserver%400.57.0) (2026-07-27)

### Features

* **config:** render deployment identity from untracked BU_* values ([1ed97dd](https://github.com/better-update/better-update/commit/1ed97ddfba1d051f8fcf24de3f876a2b03cd796a))

## [0.56.4](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.56.3...%40better-update%2Fserver%400.56.4) (2026-07-27)

**Note:** Version bump only for package @better-update/server

## [0.56.3](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.56.2...%40better-update%2Fserver%400.56.3) (2026-07-21)

**Note:** Version bump only for package @better-update/server

## [0.56.2](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.56.1...%40better-update%2Fserver%400.56.2) (2026-07-19)

**Note:** Version bump only for package @better-update/server

## [0.56.1](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.56.0...%40better-update%2Fserver%400.56.1) (2026-07-17)

**Note:** Version bump only for package @better-update/server

## [0.56.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.55.0...%40better-update%2Fserver%400.56.0) (2026-07-16)

### Features

* org-wide project membership managed from the members screen ([c31bb7d](https://github.com/better-update/better-update/commit/c31bb7d4d05fa45d5926e5fb33905483d8b4bbe1))

## [0.55.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.54.0...%40better-update%2Fserver%400.55.0) (2026-07-16)

### Features

* server-side pagination, search and name embedding across all lists and pickers ([eb9f82b](https://github.com/better-update/better-update/commit/eb9f82bcd98093b922b0eb13c530e68643b55b7b))

## [0.54.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.53.1...%40better-update%2Fserver%400.54.0) (2026-07-15)

### Features

* **server:** serve full bundles and /api/config from Workers Cache ([c6dfc0f](https://github.com/better-update/better-update/commit/c6dfc0f53cea9f6217be7c11ed857e103cdecf7f))

## [0.53.1](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.53.0...%40better-update%2Fserver%400.53.1) (2026-07-15)

**Note:** Version bump only for package @better-update/server

## [0.53.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.52.2...%40better-update%2Fserver%400.53.0) (2026-07-14)

### Features

* **cli:** multi-account Apple login with session switching ([66f39e7](https://github.com/better-update/better-update/commit/66f39e7f160954919fc9f78fb067850ede88ffc5))

### Bug Fixes

* **server:** never serve embedded baselines as OTA updates ([cfb655c](https://github.com/better-update/better-update/commit/cfb655c91f6b67b28cf0234c86b60b4af1a34fd9))

## [0.52.2](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.52.1...%40better-update%2Fserver%400.52.2) (2026-07-13)

**Note:** Version bump only for package @better-update/server

## [0.52.1](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.52.0...%40better-update%2Fserver%400.52.1) (2026-07-09)

**Note:** Version bump only for package @better-update/server

## [0.52.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.51.0...%40better-update%2Fserver%400.52.0) (2026-07-09)

### Features

* **debug-symbols:** capture and store dSYMs, R8 mappings, and JS sourcemaps for crash symbolication ([b6135b0](https://github.com/better-update/better-update/commit/b6135b0260f8c12b9d2770e9b304338b8ba1a4ac))

## [0.51.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.50.0...%40better-update%2Fserver%400.51.0) (2026-07-09)

### Features

* **credentials:** org-wide all-projects bindings and compact project chips ([4ee6da8](https://github.com/better-update/better-update/commit/4ee6da8fa08dd47181c4dd44c47c1bc4f8356eba))

## [0.50.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.49.1...%40better-update%2Fserver%400.50.0) (2026-07-08)

### Features

* migrate dashboard to shadcn base-ui and purge coss/ui ([ee53d73](https://github.com/better-update/better-update/commit/ee53d73937502be27af11b38f62164a1c309c935)), references [#626](https://github.com/better-update/better-update/issues/626)

### Bug Fixes

* **server:** fingerprint device rosters by UDID instead of portal record ids ([5e2bd3e](https://github.com/better-update/better-update/commit/5e2bd3ea91aeb123ab5212d8ea68df9b8558b2a7))

## [0.49.1](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.49.0...%40better-update%2Fserver%400.49.1) (2026-07-08)

### Bug Fixes

* **robots:** stamp project_id on robot audit entries ([9cb8a37](https://github.com/better-update/better-update/commit/9cb8a37efb33271286c9adab35e437b412813e41))
* **server:** open vault self-service to project developers and robots ([0aba6d0](https://github.com/better-update/better-update/commit/0aba6d0bb140eafdb03bc0f2ad2342a9ed74d5d6))

## [0.49.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.48.0...%40better-update%2Fserver%400.49.0) (2026-07-08)

### Features

* **robots:** allow renaming and role changes with audit logging ([dde4d2f](https://github.com/better-update/better-update/commit/dde4d2f3faf9adbfeb9f9f8e27fe6d5a4c1bf782))

## [0.48.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.47.5...%40better-update%2Fserver%400.48.0) (2026-07-08)

### ⚠ BREAKING CHANGES

* **authz:** robot-accounts API responses drop hasBearer and require
  project/role/bearer; CLIs at or below 0.59.1 fail to decode them.

### Features

* **authz:** drop legacy robot accounts for good ([7ee6545](https://github.com/better-update/better-update/commit/7ee6545638e576c7dda7425b072e0ea730b2255c))

## [0.47.5](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.47.4...%40better-update%2Fserver%400.47.5) (2026-07-06)

**Note:** Version bump only for package @better-update/server

## [0.47.4](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.47.3...%40better-update%2Fserver%400.47.4) (2026-07-06)

### Bug Fixes

* **server:** fall back to exact key match when env-var search overflows D1's LIKE cap ([b5d55fb](https://github.com/better-update/better-update/commit/b5d55fb63a05e64d4a28627429af357d5979e5df))

## [0.47.3](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.47.2...%40better-update%2Fserver%400.47.3) (2026-07-06)

### Bug Fixes

* **server:** stamp key last-used when a vault wrap is fetched ([2058290](https://github.com/better-update/better-update/commit/205829018bfdf02924dec7c7c15a74e154283e34))

## [0.47.2](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.47.1...%40better-update%2Fserver%400.47.2) (2026-07-04)

### Bug Fixes

* **server:** dedupe Apple device sync and adopt team-less devices ([aca8c58](https://github.com/better-update/better-update/commit/aca8c584ee178a604cef794ad16b335c67ee7a1d))

## [0.47.1](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.47.0...%40better-update%2Fserver%400.47.1) (2026-07-04)

**Note:** Version bump only for package @better-update/server

## [0.47.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.46.1...%40better-update%2Fserver%400.47.0) (2026-07-04)

**Note:** Version bump only for package @better-update/server

## [0.46.1](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.46.0...%40better-update%2Fserver%400.46.1) (2026-07-04)

**Note:** Version bump only for package @better-update/server

## [0.46.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.45.0...%40better-update%2Fserver%400.46.0) (2026-07-04)

**Note:** Version bump only for package @better-update/server

## [0.45.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.44.0...%40better-update%2Fserver%400.45.0) (2026-07-04)

**Note:** Version bump only for package @better-update/server

## [0.44.0](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.43.3...%40better-update%2Fserver%400.44.0) (2026-07-04)

**Note:** Version bump only for package @better-update/server

## [0.43.3](https://github.com/better-update/better-update/compare/%40better-update%2Fserver%400.43.2...%40better-update%2Fserver%400.43.3) (2026-07-03)

**Note:** Version bump only for package @better-update/server

## [0.43.2](https://github.com/better-update/better-update/compare/@better-update/server@0.43.1...@better-update/server@0.43.2) (2026-07-02)

### Bug Fixes

* **server:** admit 'robot' into the audit_logs source CHECK ([c5ff94a](https://github.com/better-update/better-update/commit/c5ff94a2f7517d5a657370eb9ca0494dceed3c3e))

## [0.43.1](https://github.com/better-update/better-update/compare/@better-update/server@0.43.0...@better-update/server@0.43.1) (2026-07-02)

**Note:** Version bump only for package @better-update/server

## [0.43.0](https://github.com/better-update/better-update/compare/@better-update/server@0.42.0...@better-update/server@0.43.0) (2026-07-02)

### Features

* **auth:** object-scope credentials and harden IAM authorization ([0b4d047](https://github.com/better-update/better-update/commit/0b4d0479a54a0c78f1ea4e9110d7681288a7a4da))

## [0.42.0](https://github.com/better-update/better-update/compare/@better-update/server@0.41.0...@better-update/server@0.42.0) (2026-07-02)

### Features

* **auth:** consolidate API key + identity into org-owned robot accounts ([ae5dcd5](https://github.com/better-update/better-update/commit/ae5dcd5c70062ebc98af6407ccb35b197853dbff))
* **auth:** harden robot accounts post-audit ([c667ad1](https://github.com/better-update/better-update/commit/c667ad1b420717fb7826d0e3fc5a54b01dcb71ed))

## [0.41.0](https://github.com/better-update/better-update/compare/@better-update/server@0.40.0...@better-update/server@0.41.0) (2026-07-01)

### Features

* **submit:** idempotent iOS submit + metadata-complete status ([947961d](https://github.com/better-update/better-update/commit/947961d70154fa7947cfed6383bbf623dd128a8b))

## [0.40.0](https://github.com/better-update/better-update/compare/@better-update/server@0.39.0...@better-update/server@0.40.0) (2026-07-01)

### Features

* **cli:** hard-block versions the server has retired ([83efd81](https://github.com/better-update/better-update/commit/83efd8176a1f06222d76e724a8be316568e44513))

## [0.39.0](https://github.com/better-update/better-update/compare/@better-update/server@0.38.0...@better-update/server@0.39.0) (2026-07-01)

### Features

* allow setting organization logo/avatar (BU-15) ([be56cb6](https://github.com/better-update/better-update/commit/be56cb6f64b40a9393767e26ddc8771e83979d6a))

## [0.38.0](https://github.com/better-update/better-update/compare/@better-update/server@0.37.3...@better-update/server@0.38.0) (2026-07-01)

### Features

* add per-variable env var documentation (label/description) ([044cdc1](https://github.com/better-update/better-update/commit/044cdc1b1706b23cc266961169ca9ae75228a90e))

## [0.37.3](https://github.com/better-update/better-update/compare/@better-update/server@0.37.2...@better-update/server@0.37.3) (2026-07-01)

### Bug Fixes

* **server:** rename vault.web.step-up audit action to vault.web.unlock ([4d0e540](https://github.com/better-update/better-update/commit/4d0e540f5febfc8ee474eb80301865ede00ed796))

## [0.37.2](https://github.com/better-update/better-update/compare/@better-update/server@0.37.1...@better-update/server@0.37.2) (2026-06-30)

**Note:** Version bump only for package @better-update/server

## [0.37.1](https://github.com/better-update/better-update/compare/@better-update/server@0.37.0...@better-update/server@0.37.1) (2026-06-29)

### Bug Fixes

* **web:** re-prompt passkey step-up inline instead of 403 dead-end ([67f48a6](https://github.com/better-update/better-update/commit/67f48a64bf22a6b82a0bac11a801199fa98fd15b))

## [0.37.0](https://github.com/better-update/better-update/compare/@better-update/server@0.36.1...@better-update/server@0.37.0) (2026-06-29)

### Features

* **vault:** env-vault default + browser self-enroll & admin grant ([9218872](https://github.com/better-update/better-update/commit/92188721387b8ad2f148391d0922f6f65aefb0ae))

## [0.36.1](https://github.com/better-update/better-update/compare/@better-update/server@0.36.0...@better-update/server@0.36.1) (2026-06-29)

**Note:** Version bump only for package @better-update/server

## [0.36.0](https://github.com/better-update/better-update/compare/@better-update/server@0.35.0...@better-update/server@0.36.0) (2026-06-29)

### Features

* **server:** two-vault repos/handlers, passkey step-up gate, vault-origin cookie+routing ([cae9b59](https://github.com/better-update/better-update/commit/cae9b593780f0367cdae6735768d5f74fd936159))

### Bug Fixes

* **server:** expect 403 (not 400) when an org API key registers a device key ([6e2f081](https://github.com/better-update/better-update/commit/6e2f081563106f4aefc416a9a5a5a642809b46e1))

## [0.35.0](https://github.com/better-update/better-update/compare/@better-update/server@0.34.0...@better-update/server@0.35.0) (2026-06-26)

### Features

* **credentials:** show keystore --name distinct from key alias ([1c7e395](https://github.com/better-update/better-update/commit/1c7e3956cf26a32ec9099096401bfff35c1ca1c8))

## [0.34.0](https://github.com/better-update/better-update/compare/@better-update/server@0.33.0...@better-update/server@0.34.0) (2026-06-25)

### Features

* add project logo upload to the portal ([c0f5002](https://github.com/better-update/better-update/commit/c0f5002999a476e3bb16016926e2e55af700b41e))

## [0.33.0](https://github.com/better-update/better-update/compare/@better-update/server@0.32.3...@better-update/server@0.33.0) (2026-06-23)

### Features

* **projects:** archive/unarchive with read-only enforcement (BU-2) ([d677f49](https://github.com/better-update/better-update/commit/d677f49176580a95aacde53495fd81dedc88ac7f)) - by @trancong12102

## [0.32.3](https://github.com/better-update/better-update/compare/@better-update/server@0.32.2...@better-update/server@0.32.3) (2026-06-22)

### Bug Fixes

* **server:** dedupe update_assets and report the real 409 constraint ([441cb16](https://github.com/better-update/better-update/commit/441cb166fe3a3172888b9b60ff458efcc200e30e)) - by @trancong12102

## [0.32.2](https://github.com/better-update/better-update/compare/@better-update/server@0.32.1...@better-update/server@0.32.2) (2026-06-18)

### Bug Fixes

* repoint better-update.dev to updates.jmango360.dev ([3f36350](https://github.com/better-update/better-update/commit/3f36350247d4be30c8fc7bf803b136b112aa75ef)) - by @trancong12102

## [0.32.1](https://github.com/better-update/better-update/compare/@better-update/server@0.32.0...@better-update/server@0.32.1) (2026-06-18)

### Bug Fixes

* **server:** chunk asset findByHashes under D1's 100-param ceiling ([16823f6](https://github.com/better-update/better-update/commit/16823f6dcfc70253e72a8a895d4899daae2611e2)) - by @trancong12102

## [0.32.0](https://github.com/better-update/better-update/compare/@better-update/server@0.31.2...@better-update/server@0.32.0) (2026-06-17)

### Features

* add Apple push/pay/pass-type cert vault + iOS dev-build install link ([95228b5](https://github.com/better-update/better-update/commit/95228b5f15b4b96ec227ae43c4ae6f3ace862349)) - by @trancong12102

## [0.31.2](https://github.com/better-update/better-update/compare/@better-update/server@0.31.1...@better-update/server@0.31.2) (2026-06-17)

**Note:** Version bump only for package @better-update/server

## [0.31.1](https://github.com/better-update/better-update/compare/@better-update/server@0.31.0...@better-update/server@0.31.1) (2026-06-11)

### Bug Fixes

* **web:** cross-page UI audit — fix latent bugs and align pages to house style ([b04cdcc](https://github.com/better-update/better-update/commit/b04cdcc61fabaea2ce5abb8c416fdb88bfd48c6a)) - by @trancong12102

## [0.31.0](https://github.com/better-update/better-update/compare/@better-update/server@0.30.0...@better-update/server@0.31.0) (2026-06-11)

### Features

* **web:** polish dashboard list views and add server-side search ([299260e](https://github.com/better-update/better-update/commit/299260ef7634cf4064e0f71f6321bd3b4aea50a5)) - by @trancong12102

## [0.30.0](https://github.com/better-update/better-update/compare/@better-update/server@0.29.2...@better-update/server@0.30.0) (2026-06-10)

### Features

* **vault:** bind IAM lifecycle to credential-vault recipients ([f15b1e4](https://github.com/better-update/better-update/commit/f15b1e46dc4fa192dd4b2d688fcb7ffb9279de0b)) - by @trancong12102

## [0.29.2](https://github.com/better-update/better-update/compare/@better-update/server@0.29.1...@better-update/server@0.29.2) (2026-06-10)

**Note:** Version bump only for package @better-update/server

## [0.29.1](https://github.com/better-update/better-update/compare/@better-update/server@0.29.0...@better-update/server@0.29.1) (2026-06-10)

**Note:** Version bump only for package @better-update/server

## [0.29.0](https://github.com/better-update/better-update/compare/@better-update/server@0.28.0...@better-update/server@0.29.0) (2026-06-09)

### Features

* **server:** migrate repositories to type-safe Kysely with read replication ([dac78cb](https://github.com/better-update/better-update/commit/dac78cbaf7363db79bd0f93ce401cb94a4428e47)) - by @trancong12102

## [0.28.0](https://github.com/better-update/better-update/compare/@better-update/server@0.27.1...@better-update/server@0.28.0) (2026-06-08)

### Features

* **devices:** sync device roster with App Store Connect ([5b4e0ca](https://github.com/better-update/better-update/commit/5b4e0ca3f86fa87b99b151cccd2e09c2681cebd8)) - by @trancong12102

## [0.27.1](https://github.com/better-update/better-update/compare/@better-update/server@0.27.0...@better-update/server@0.27.1) (2026-06-08)

### Bug Fixes

* **devices:** translate invalid appleTeamId to 404 instead of 500 ([6ad96d9](https://github.com/better-update/better-update/commit/6ad96d917e7bab3ec53fbd30d90155f6fdfde290)) - by @trancong12102

## [0.27.0](https://github.com/better-update/better-update/compare/@better-update/server@0.26.0...@better-update/server@0.27.0) (2026-06-08)

### Features

* **credentials:** capture & display Google service-account client_id (EAS parity) ([e14e8f7](https://github.com/better-update/better-update/commit/e14e8f70352f542cb2700384e83795f2eff4d72b)) - by @trancong12102

## [0.26.0](https://github.com/better-update/better-update/compare/@better-update/server@0.25.0...@better-update/server@0.26.0) (2026-06-08)

### Features

* **credentials:** store & show Android keystore type (JKS/PKCS12) ([20cd16c](https://github.com/better-update/better-update/commit/20cd16cf3ac9cc5f1e9acec9cddfb5dbef851a8e)) - by @trancong12102

## [0.25.0](https://github.com/better-update/better-update/compare/@better-update/server@0.24.1...@better-update/server@0.25.0) (2026-06-07)

### Features

* **web:** enrich credential, audit-log & vault dashboard surfaces ([e8b9634](https://github.com/better-update/better-update/commit/e8b963402dcb2f000efb447373352eb1d2e3d701)) - by @trancong12102

## [0.24.1](https://github.com/better-update/better-update/compare/@better-update/server@0.24.0...@better-update/server@0.24.1) (2026-06-05)

### Bug Fixes

* **credentials:** bind Android keystore to seeded Default group, not a duplicate create ([a9ca514](https://github.com/better-update/better-update/commit/a9ca5149cf49ceb7371a947672df0b111afd51e7)) - by @trancong12102

## [0.24.0](https://github.com/better-update/better-update/compare/@better-update/server@0.23.1...@better-update/server@0.24.0) (2026-06-05)

### Features

* **environments:** user-defined environments + built-in dev/preview/production lock ([a647410](https://github.com/better-update/better-update/commit/a647410b7f4865c2a797f0b8c5d04add0b74fa96)) - by @trancong12102

## [0.23.1](https://github.com/better-update/better-update/compare/@better-update/server@0.23.0...@better-update/server@0.23.1) (2026-06-05)

**Note:** Version bump only for package @better-update/server

## [0.23.0](https://github.com/better-update/better-update/compare/@better-update/server@0.22.1...@better-update/server@0.23.0) (2026-06-04)

### ⚠ BREAKING CHANGES

* **authz:** authz model replaced (organization_role/environment_grant dropped,
no migration); api-keys and non-owner members are default-deny until a policy is
attached; member.role is owner|member only. Prod data is wiped before deploy.

### Features

* **authz:** unify better-auth and IAM into a single policy gate ([92a3cf2](https://github.com/better-update/better-update/commit/92a3cf21a461aabb61d84d20ba11e781bcec21aa)) - by @trancong12102

## [0.22.1](https://github.com/better-update/better-update/compare/@better-update/server@0.22.0...@better-update/server@0.22.1) (2026-06-03)

**Note:** Version bump only for package @better-update/server

## [0.22.0](https://github.com/better-update/better-update/compare/@better-update/server@0.21.1...@better-update/server@0.22.0) (2026-06-03)

### Features

* **server:** add IAM-style authz with roles and per-scope ABAC grants ([a2cfd9c](https://github.com/better-update/better-update/commit/a2cfd9c4ef4f3aa2d69e3542c61074eda85cd54c)) - by @trancong12102

## [0.21.1](https://github.com/better-update/better-update/compare/@better-update/server@0.21.0...@better-update/server@0.21.1) (2026-06-03)

**Note:** Version bump only for package @better-update/server

## [0.21.0](https://github.com/better-update/better-update/compare/@better-update/server@0.20.0...@better-update/server@0.21.0) (2026-06-02)

### Features

* **env-vars:** raise per-scope variable cap from 100 to 5000 ([5bccf68](https://github.com/better-update/better-update/commit/5bccf68b87525d3891240fb92b630566fb37934c)) - by @trancong12102

## [0.20.0](https://github.com/better-update/better-update/compare/@better-update/server@0.19.0...@better-update/server@0.20.0) (2026-06-02)

### Features

* **auth:** superadmin-gated user approval for dev phase ([69f97e3](https://github.com/better-update/better-update/commit/69f97e3ab39436f97decd3fca454d63e9ec794bb)) - by @trancong12102

## [0.19.0](https://github.com/better-update/better-update/compare/@better-update/server@0.18.0...@better-update/server@0.19.0) (2026-06-01)

### Features

* **auth:** add Google OAuth sign-in alongside GitHub ([3606f0b](https://github.com/better-update/better-update/commit/3606f0be72e8b16031411dd71391af552ddecdc0)) - by @trancong12102

## [0.18.0](https://github.com/better-update/better-update/compare/@better-update/server@0.17.0...@better-update/server@0.18.0) (2026-06-01)

### Features

* **ota:** server-side signature policy, bundle-diffing hardening, self-verify harness ([6caca42](https://github.com/better-update/better-update/commit/6caca42031007cdffb7bd4e86896c1c4a82d16d1)) - by @trancong12102
* **server:** add clock-skew guard, scope-key + signed-update recency invariant ([ae0eec5](https://github.com/better-update/better-update/commit/ae0eec571e0216b420aea77ac32acf389186df63)) - by @trancong12102
* **server:** bsdiff A-IM patch content-negotiation + static R2 patch serving ([30c60ab](https://github.com/better-update/better-update/commit/30c60ab088df1b2c85ac503095d41ccd61f49ca5)) - by @trancong12102
* **server:** manifest serving — filters, anti-brick skip, full branch-mapping evaluator ([9e44fa7](https://github.com/better-update/better-update/commit/9e44fa722c63bde47c9c25387ca195cab647cece)) - by @trancong12102
* **server:** OTA retention reaper (updates + assets + patch blobs) ([72a0e25](https://github.com/better-update/better-update/commit/72a0e2531b29dd94978793efdd68eb62e2856d5e)) - by @trancong12102
* **server:** per-scopeKey metadata storage + tenant-isolated manifest cache ([589103c](https://github.com/better-update/better-update/commit/589103cad29f2174878d7a6c7e533d240ae8e162)) - by @trancong12102
* **server:** publish-time code-signing verify + embedded-id pinning + git provenance + opt-in 226 ([b135fa1](https://github.com/better-update/better-update/commit/b135fa12e7c78d3863f5b5564b950ad414d3a53e)) - by @trancong12102

### Bug Fixes

* **lint:** use default node:path import for oxlint 1.67 import-style ([3983aba](https://github.com/better-update/better-update/commit/3983aba521b86b54813c7756b99ed4d8ef39627e)) - by @trancong12102

## [0.17.0](https://github.com/better-update/better-update/compare/@better-update/server@0.16.0...@better-update/server@0.17.0) (2026-05-28)

### ⚠ BREAKING CHANGES

* **env-vars:** migration 0049 recreates env_vars without a plaintext value
column; existing env var data is dropped and must be re-set via the CLI.
* **env-vars:** env vars are keyed by (scope, key, environment) with a
per-environment value; existing rows are recreated empty (no data migration).

### Features

* **env-vars:** end-to-end encrypt + version environment variables ([#9](https://github.com/better-update/better-update/issues/9)) ([7062a44](https://github.com/better-update/better-update/commit/7062a4448d8640bdcc41de7d2dcf86cb8259662a)) - by @trancong12102
* **env-vars:** scope env var uniqueness to (key, environment) ([8394cab](https://github.com/better-update/better-update/commit/8394cab2aee4d97f9146a439e09096ba5ab0ef48)) - by @trancong12102

## [0.16.0](https://github.com/better-update/better-update/compare/@better-update/server@0.15.2...@better-update/server@0.16.0) (2026-05-27)

### Features

* **auth:** authenticate the CLI with Better Auth sessions ([61444d2](https://github.com/better-update/better-update/commit/61444d28ad50acf60d37877f7ccb10b38c33df0f)) - by @trancong12102

## [0.15.2](https://github.com/better-update/better-update/compare/@better-update/server@0.15.1...@better-update/server@0.15.2) (2026-05-21)

**Note:** Version bump only for package @better-update/server

## [0.15.1](https://github.com/better-update/better-update/compare/@better-update/server@0.15.0...@better-update/server@0.15.1) (2026-05-21)

**Note:** Version bump only for package @better-update/server

## [0.15.0](https://github.com/better-update/better-update/compare/@better-update/server@0.14.0...@better-update/server@0.15.0) (2026-05-21)

### Features

* client-side E2E encrypted credential vault ([6e36671](https://github.com/better-update/better-update/commit/6e3667168e57a90a422b389f3e6337a13f8dddc4)) - by @trancong12102

## [0.14.0](https://github.com/better-update/better-update/compare/@better-update/server@0.13.0...@better-update/server@0.14.0) (2026-05-19)

### Features

* store submissions, iOS app metadata, credentials EAS-parity rework ([4198f66](https://github.com/better-update/better-update/commit/4198f66c7171ba065c2712e0d0007a6166d4983e)) - by @trancong12102

## [0.13.0](https://github.com/better-update/better-update/compare/@better-update/server@0.12.0...@better-update/server@0.13.0) (2026-05-19)

### Features

* **server:** seed production/staging/preview branches and channels on project create ([cb5bc4b](https://github.com/better-update/better-update/commit/cb5bc4b512dd0c7212a2c1df6893dc8c67e8c1f8)) - by @trancong12102

## [0.12.0](https://github.com/better-update/better-update/compare/@better-update/server@0.11.0...@better-update/server@0.12.0) (2026-05-19)

### Features

* **builds:** mark dirty git working tree on build records ([e5d99cf](https://github.com/better-update/better-update/commit/e5d99cf2c5522ea1de04222849bc7e5c5d444ca5)) - by @trancong12102

## [0.11.0](https://github.com/better-update/better-update/compare/@better-update/server@0.10.1...@better-update/server@0.11.0) (2026-05-19)

### Features

* android multi credential sets resolvable by build profile ([7e71890](https://github.com/better-update/better-update/commit/7e718901a77df5bb180417a459870acb5751a212)) - by @trancong12102
* dashboard parity wave (fingerprints, env vars, build audience, update detail) ([d9930d7](https://github.com/better-update/better-update/commit/d9930d7575f435c120e153237dcee7f35b191d57)) - by @trancong12102
* per-update bundle size + downloads stats ([9ff1b14](https://github.com/better-update/better-update/commit/9ff1b1410104dcb0fe4fa5ddbf1b1c82ffae5959)) - by @trancong12102

## [0.10.1](https://github.com/better-update/better-update/compare/@better-update/server@0.10.0...@better-update/server@0.10.1) (2026-05-18)

### Bug Fixes

* **server,cli:** fall back to org+team ASC key when bundle config has none bound ([41671aa](https://github.com/better-update/better-update/commit/41671aaed30332a133138b47dac5e4d9311030ac)) - by @trancong12102

## [0.10.0](https://github.com/better-update/better-update/compare/@better-update/server@0.9.0...@better-update/server@0.10.0) (2026-05-18)

### Features

* **cli:** unblock multi-target iOS builds with per-target signing + auto-provision ([b8af83b](https://github.com/better-update/better-update/commit/b8af83be500cfaca7a2532a5160afe74e6fa914a)) - by @trancong12102

## [0.9.0](https://github.com/better-update/better-update/compare/@better-update/server@0.8.0...@better-update/server@0.9.0) (2026-05-18)

### ⚠ BREAKING CHANGES

* **env-vars:** drop encryption, render sensitive values with reveal + copy

### Features

* **cli:** add Apple ID iOS credentials flow + env lookup-by-key + interactive publish picker ([4dd34d3](https://github.com/better-update/better-update/commit/4dd34d3895ea8613eb4f2a9cd03f07001bea0b67)) - by @trancong12102
* **env-vars:** drop encryption, render sensitive values with reveal + copy ([4176a46](https://github.com/better-update/better-update/commit/4176a46cb642a0ef611e12f0a28bd548de0fc8ef)) - by @trancong12102

## [0.8.0](https://github.com/better-update/better-update/compare/@better-update/server@0.7.1...@better-update/server@0.8.0) (2026-05-18)

### Features

* **env-vars:** rewrite to EAS-style multi-env + org-scoped vars ([ddd0995](https://github.com/better-update/better-update/commit/ddd099505d513f73b3b93a339fa64b4be819737c)) - by @trancong12102

## [0.7.1](https://github.com/better-update/better-update/compare/@better-update/server@0.7.0...@better-update/server@0.7.1) (2026-05-15)

**Note:** Version bump only for package @better-update/server

## [0.7.0](https://github.com/better-update/better-update/compare/@better-update/server@0.6.1...@better-update/server@0.7.0) (2026-05-13)

### Features

* **cli:** fill remaining EAS-parity gaps in build, credentials, update ([ea80a9d](https://github.com/better-update/better-update/commit/ea80a9d72fb0d2ccd6b045d6ae819a77deb40cd8)) - by @trancong12102
* fill EAS CLI parity gaps (P0/P1) for builds, env, credentials, devices ([6b6b12d](https://github.com/better-update/better-update/commit/6b6b12d4ed7d1aa02f13a0de91379e3e249d2fd2)) - by @trancong12102
* move build credential generation client-side and expand CLI surface ([d1ee3b2](https://github.com/better-update/better-update/commit/d1ee3b227708cf92585070749800ce905d21e7a0)) - by @trancong12102

## [0.6.1](https://github.com/better-update/better-update/compare/@better-update/server@0.6.0...@better-update/server@0.6.1) (2026-05-07)

### Bug Fixes

* **server:** correct gc-utils cutoff bounds assertion ([ffaf417](https://github.com/better-update/better-update/commit/ffaf41736727ace0337c927f707c734dae7e8ca6)) - by @trancong12102

## [0.6.0](https://github.com/better-update/better-update/compare/@better-update/server@0.5.0...@better-update/server@0.6.0) (2026-05-07)

### Features

* send transactional invite emails via Cloudflare Email Service ([3b4e80c](https://github.com/better-update/better-update/commit/3b4e80c4e05d97a4f670db0ac29c95bc36ef6e85)) - by @trancong12102

## [0.5.0](https://github.com/better-update/better-update/compare/@better-update/server@0.4.1...@better-update/server@0.5.0) (2026-05-07)

### Features

* page-numbered pagination with sort across list endpoints ([ff90874](https://github.com/better-update/better-update/commit/ff90874474fb138e9aed36294de2029abce94d7a)) - by @trancong12102

## [0.4.1](https://github.com/better-update/better-update/compare/@better-update/server@0.4.0...@better-update/server@0.4.1) (2026-05-06)

### Bug Fixes

* **web:** harden route error handling and drop route loaders ([72808c1](https://github.com/better-update/better-update/commit/72808c17fbae3753e6f8252c626933af07d79f2f)) - by @trancong12102

## [0.4.0](https://github.com/better-update/better-update/compare/@better-update/server@0.3.3...@better-update/server@0.4.0) (2026-05-06)

### ⚠ BREAKING CHANGES

* merge api + web onto single domain (better-update.dev)
* **web:** server env vars ACCOUNTS_URL and CONSOLE_URL are
replaced by WEB_URL. CLI config key accountsUrl and env
BETTER_UPDATE_ACCOUNTS_URL are replaced by webUrl and
BETTER_UPDATE_WEB_URL.

### Features

* cursor pagination, FTS search, and compatibility-matrix refactor ([b03ac24](https://github.com/better-update/better-update/commit/b03ac24288274621a035b069c413194f0a179441)) - by @trancong12102
* **ui:** migrate to @coss/ui ([7b00e3a](https://github.com/better-update/better-update/commit/7b00e3aedb10317e1df5b3bfb259930c3f2f3e92)) - by @trancong12102

### Bug Fixes

* **server:** harden credential plist parsing ([562e9ac](https://github.com/better-update/better-update/commit/562e9acd81936c87f515c7c5b7c89155d350f35b)) - by @trancong12102

### Code Refactoring

* merge api + web onto single domain (better-update.dev) ([63acb2e](https://github.com/better-update/better-update/commit/63acb2ec54d3cfaafbfc68baebf9c0a770ced7c0)) - by @trancong12102
* **web:** merge accounts + dashboard into apps/web TanStack Start SSR ([98c4e10](https://github.com/better-update/better-update/commit/98c4e10b7040f60f0a909145fc320f2bf1355907)) - by @trancong12102

## [0.3.3](https://github.com/better-update/better-update/compare/@better-update/server@0.3.2...@better-update/server@0.3.3) (2026-04-22)

### Bug Fixes

* **server:** use PUBLIC_API_URL for install/registration origins ([395bfae](https://github.com/better-update/better-update/commit/395bfae8d70cb193de9b72c9df1d23a2b3f86087)) - by @trancong12102

## [0.3.2](https://github.com/better-update/better-update/compare/@better-update/server@0.3.1...@better-update/server@0.3.2) (2026-04-22)

**Note:** Version bump only for package @better-update/server

## [0.3.1](https://github.com/better-update/better-update/compare/@better-update/server@0.3.0...@better-update/server@0.3.1) (2026-04-22)

**Note:** Version bump only for package @better-update/server

## [0.3.0](https://github.com/better-update/better-update/compare/@better-update/server@0.2.1...@better-update/server@0.3.0) (2026-04-22)

### Features

* **apps:** add repository metadata to app manifests ([c9cd84b](https://github.com/better-update/better-update/commit/c9cd84b8dd8c0f57f262d92b76cc19aa4fcdf6d9)) - by @trancong12102

## [0.2.2](https://github.com/better-update/better-update/compare/@better-update/server@0.2.1...@better-update/server@0.2.2) (2026-04-22)

**Note:** Version bump only for package @better-update/server

## [0.2.1](https://github.com/better-update/better-update/compare/@better-update/server@0.2.0...@better-update/server@0.2.1) (2026-04-22)

**Note:** Version bump only for package @better-update/server

## [0.2.0](https://github.com/better-update/better-update/compare/@better-update/server@0.1.0...@better-update/server@0.2.0) (2026-04-22)

### Features

* **accounts:** github-only login redesign + dashboard→console split cleanup ([121f822](https://github.com/better-update/better-update/commit/121f822bcfd9e379d23d4d6b3e5c01849cf625d1)) - by @trancong12102
* **deploy:** auto-deploy wrangler apps on release tag ([4e1912c](https://github.com/better-update/better-update/commit/4e1912c0d59d52a5028d6ddd61e4407309584643)) - by @trancong12102

### Bug Fixes

* **server:** disable Vite dev CORS so Worker owns preflight ([5ada572](https://github.com/better-update/better-update/commit/5ada572e2065004aeb6ff74a16ddd0c421717811)) - by @trancong12102

## 0.1.0 (2026-04-21)

### Features

* add audit log dashboard page and handler integration ([9227ed2](https://github.com/better-update/better-update/commit/9227ed2fc2fc02e10b0885a81c415098b343914a)) - by @trancong12102
* add branch deletion with cascade cleanup ([6447b0b](https://github.com/better-update/better-update/commit/6447b0b1a0ea81684a6d4904f28a499787626ce1)) - by @trancong12102
* add branch/channel delete UI, rollout target guard, and E2E tests ([9a3f26d](https://github.com/better-update/better-update/commit/9a3f26d7a3c775fd96e963f99d970eaace41dcc5)) - by @trancong12102
* add branches CRUD with project detail page and E2E tests ([624ceed](https://github.com/better-update/better-update/commit/624ceed9b000ea026ed50b2be00b5ccab47ad44c)) - by @trancong12102
* add build install link API endpoint and fix create org button ([513dbbb](https://github.com/better-update/better-update/commit/513dbbb7c8b31cfbd5199010da65ddaddacc958b)) - by @trancong12102
* add build registry with presigned URL upload and artifact management ([69a0ad0](https://github.com/better-update/better-update/commit/69a0ad0fd54c1273614185bf475489b4a30af717)) - by @trancong12102
* add bundle diffing data layer (migration, repos, protocol headers, extensions) ([31f8311](https://github.com/better-update/better-update/commit/31f8311917b07e69b76db8c9e4d7bcc02903f0ef)) - by @trancong12102
* add channel deletion with cache invalidation ([7586cbb](https://github.com/better-update/better-update/commit/7586cbb0cfc9a0793993e15936aa241956719323)) - by @trancong12102
* add channels CRUD with project detail UI and E2E tests ([a953ed6](https://github.com/better-update/better-update/commit/a953ed66d59d7cdd23e5d9abf79ee02dbd0a124c)) - by @trancong12102
* add CLI update publish command ([5f4268a](https://github.com/better-update/better-update/commit/5f4268a90bacb8a231bbc98ca92bd70452bcf02c)) - by @trancong12102
* add credential repository, handler, and wire into server entry point ([d69c919](https://github.com/better-update/better-update/commit/d69c919e06be5e5c35c30f78cf2bd844a726d3a4)) - by @trancong12102
* add credential vault foundation (migration, encryption, RBAC) ([59dc591](https://github.com/better-update/better-update/commit/59dc591640c27c01ce6b0f8cec536a2e18ca5edd)) - by @trancong12102
* add deployment analytics with WAE tracking, query API, and dashboard charts ([1b3c730](https://github.com/better-update/better-update/commit/1b3c730cea3158d57b4b1d4a7ea5331a27466f55)) - by @trancong12102
* add environment variables (Phase 2) ([e88b91f](https://github.com/better-update/better-update/commit/e88b91f1569c5a0f8176213c9d09f1f104140eb6)) - by @trancong12102
* add Expo Updates protocol manifest serving with E2E tests ([3d4fec7](https://github.com/better-update/better-update/commit/3d4fec79f56f0bab37610ac961cf2b809eed480b)) - by @trancong12102
* add L1 Cache API for manifest response caching ([32404fe](https://github.com/better-update/better-update/commit/32404feff6821a46c590f016c3a1976d980cfc93)) - by @trancong12102
* add per-update rollout resolution domain layer and repository methods ([1d78352](https://github.com/better-update/better-update/commit/1d78352357173ffd63611cc9b5155ad5a3c53c6f)) - by @trancong12102
* add project deletion with cascade cleanup ([5f494d5](https://github.com/better-update/better-update/commit/5f494d5cff7309bcb18a8a5eb7a3c378ebb546d7)) - by @trancong12102
* add project rename endpoint, pagination UI, and E2E tests ([c49a45c](https://github.com/better-update/better-update/commit/c49a45c89794dc7aa982459ceaf3ac4acc9f8a0e)) - by @trancong12102
* add public asset download endpoint with edge caching ([3cc7a77](https://github.com/better-update/better-update/commit/3cc7a77535a98fd546c288125de8517a97e80b23)) - by @trancong12102
* add user account management page ([6216644](https://github.com/better-update/better-update/commit/6216644b8fb8cb82ce12ab3fa5cce04812e3edc9)) - by @trancong12102
* **cli,server,dashboard:** close EAS Update feature gaps ([#4](https://github.com/better-update/better-update/issues/4), [#6](https://github.com/better-update/better-update/issues/6), [#7](https://github.com/better-update/better-update/issues/7), [#2](https://github.com/better-update/better-update/issues/2)) ([ecdc224](https://github.com/better-update/better-update/commit/ecdc22423f4117ab27ddac15e175329bf50c1031)) - by @trancong12102
* **cli,server:** integrate EAS CLI libraries, Apple auto-provisioning, and content-type-namespaced asset hashing ([ff3d881](https://github.com/better-update/better-update/commit/ff3d8812a27387e2331cc9e01741f4c01195e31a)) - by @trancong12102
* evaluate branch mapping in manifest resolution ([6273f5b](https://github.com/better-update/better-update/commit/6273f5b3918b3a5a36bf99884cae19bd760ac0d2)) - by @trancong12102
* implement branch rollout management API ([bfa16f9](https://github.com/better-update/better-update/commit/bfa16f97d6b81483e024717000d253973ca2968c)) - by @trancong12102
* implement bundle diffing handler integration ([6d644ac](https://github.com/better-update/better-update/commit/6d644acb88ee4de2e6e64cbb54fc9d80fdc7ca12)) - by @trancong12102
* implement extra params parsing, echo, and analytics tracking ([f258ad6](https://github.com/better-update/better-update/commit/f258ad6c336fd5a46925cf85ac2422928c08fdb2)) - by @trancong12102
* implement updates and assets CRUD with R2 uploads and dashboard UI ([70c7940](https://github.com/better-update/better-update/commit/70c7940eaf87878842f91069e21a8f7c69e844f4)) - by @trancong12102
* integrate per-update rollout resolution into manifest serving ([77305c8](https://github.com/better-update/better-update/commit/77305c8212fb2d24b5f9995b345bdd9959d0774e)) - by @trancong12102
* **repo:** add ota build compatibility matrix ([a715a02](https://github.com/better-update/better-update/commit/a715a02b3130e33ffc6263203e4d08ee5f2adc17)) - by @trancong12102
* **repo:** add rollback-to-embedded flows ([f5fe1c4](https://github.com/better-update/better-update/commit/f5fe1c439ad7424dc671d84a7b81721e9b6976ad)) - by @trancong12102
* **repo:** add update lifecycle and credential flows ([f55cf5d](https://github.com/better-update/better-update/commit/f55cf5dea7874540fef6c9620ab8ced7c78e872f)) - by @trancong12102
* **repo:** expand build management coverage and dashboard details ([96d8d11](https://github.com/better-update/better-update/commit/96d8d11c41a171d67a3dad82d936c924a3e614c7)) - by @trancong12102
* **repo:** switch uploads to direct r2 flow ([736e7f1](https://github.com/better-update/better-update/commit/736e7f17d887a773b35038119981b31195b4f510)) - by @trancong12102
* **server,cli:** add build-credentials resolver with roster-hash gated profile regen ([e3a42f8](https://github.com/better-update/better-update/commit/e3a42f86eb7dfd6ec20edeafae6e1aae9c5f76ad)) - by @trancong12102
* **server:** add structured JSON logging and enforce no-console rule ([3641e41](https://github.com/better-update/better-update/commit/3641e410d9c837c05e525bd20539fdd36fe3cb99)) - by @trancong12102
* **server:** harden publish path coordination ([3bf4d98](https://github.com/better-update/better-update/commit/3bf4d985131b3182b9506bd95d55a1566a8f545e)) - by @trancong12102

### Bug Fixes

* address council review findings for audit log ([badcd92](https://github.com/better-update/better-update/commit/badcd92998385bf803d1be12279f6b61a307c20e)) - by @trancong12102
* address council review findings for branch rollout ([ae369e0](https://github.com/better-update/better-update/commit/ae369e00417388a73a8048e81736c9fe0a7c8347)) - by @trancong12102
* address council review findings for build registry ([fb09be6](https://github.com/better-update/better-update/commit/fb09be63887d9e780d61953dfd8e7f1938c3de0e)) - by @trancong12102
* address council review findings for deployment analytics ([288f18f](https://github.com/better-update/better-update/commit/288f18fef4ebbf0e0d294a5a63be2af58760882b)) - by @trancong12102
* address council review findings for environment variables ([d1c91dd](https://github.com/better-update/better-update/commit/d1c91ddf338231ff13ee05cb0b9cdce58ab33352)) - by @trancong12102
* address council review findings for install link and org dialog ([1f637ac](https://github.com/better-update/better-update/commit/1f637ac9bf137665e4214b83393256a65dedadff)) - by @trancong12102
* address council review findings for manifest cache ([3e08f1f](https://github.com/better-update/better-update/commit/3e08f1f74893f51fd8599efd69db2d346f88e5c0)) - by @trancong12102
* address P1-P2 council review findings for credential vault ([dcbc47d](https://github.com/better-update/better-update/commit/dcbc47d5e422cd3d6fb625e004d766f83ed8eff1)) - by @trancong12102
* address remaining P2-P3 council review findings ([4d39840](https://github.com/better-update/better-update/commit/4d39840d7aee7fbddd270c8e854be88774b534dc)) - by @trancong12102
* move env-specific vars from wrangler.jsonc to .env ([5c4da1b](https://github.com/better-update/better-update/commit/5c4da1b1866f2165012ce905df564c74cc4d00c7)) - by @trancong12102
* refine per-update rollout edge cases and clean up manifest repo ([b9696af](https://github.com/better-update/better-update/commit/b9696afd03141c1c53a4598d3260804c779ab383)) - by @trancong12102
* **repo:** add knip dead code detection, fix timing-safe HMAC verification ([ef3e3b6](https://github.com/better-update/better-update/commit/ef3e3b6c6d936e85346ed2b0f53941e92cc8d226)) - by @trancong12102
* **repo:** harden update publish and republish flows ([5b2a7b7](https://github.com/better-update/better-update/commit/5b2a7b7dc164baf29bbe54db83174f3a1f09b503)) - by @trancong12102
* **repo:** stream update artifacts and enable signed promote flows ([4ed09f1](https://github.com/better-update/better-update/commit/4ed09f15909e44a68e597a28d00c7b0825448211)) - by @trancong12102
* **server:** harden auth, deduplicate code, and fix council review findings ([f268f01](https://github.com/better-update/better-update/commit/f268f01574ee31e1f7094f1cf37fb0b660067ca0)) - by @trancong12102
* **server:** implement expo-current-update-id 204 short-circuit and reduce response copies ([021c6a7](https://github.com/better-update/better-update/commit/021c6a7a5258da87baefcf9947159eea386d9849)) - by @trancong12102
* set ASSET_CDN_URL in E2E env to restore manifest-serving test ([53bc847](https://github.com/better-update/better-update/commit/53bc847550f4711a5ca2b9d2c48099b8b24ab78a)) - by @trancong12102
* use literal type for audit log source field ([5046bf2](https://github.com/better-update/better-update/commit/5046bf2b21e4d3ebc297ade1d06bc29927a11a2f)) - by @trancong12102
* wrap Uint8Array params with asBuffer for tsgo BufferSource compat ([01d6cc3](https://github.com/better-update/better-update/commit/01d6cc308cb9c4cfdf7cc7984ab1cbeea8f2deca)) - by @trancong12102
