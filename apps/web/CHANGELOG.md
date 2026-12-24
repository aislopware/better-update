# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [0.89.3](https://github.com/aislopware/better-update/compare/%40better-update%2Fweb%400.89.2...%40better-update%2Fweb%400.89.3) (2026-12-24)

### Bug Fixes

* **web:** repair forms, dialogs and session handling ([b28fad5](https://github.com/aislopware/better-update/commit/b28fad58f5f9bbc67c33352c0cfe3849b2ff739e))

## [0.89.2](https://github.com/aislopware/better-update/compare/%40better-update%2Fweb%400.89.1...%40better-update%2Fweb%400.89.2) (2026-12-01)

**Note:** Version bump only for package @better-update/web

## [0.89.1](https://github.com/aislopware/better-update/compare/%40better-update%2Fweb%400.89.0...%40better-update%2Fweb%400.89.1) (2026-12-01)

**Note:** Version bump only for package @better-update/web

## [0.89.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fweb%400.88.2...%40better-update%2Fweb%400.89.0) (2026-11-11)

### Features

* **server:** let a deployment reserve org creation to superadmins ([13fa376](https://github.com/aislopware/better-update/commit/13fa3764e6ee30fb75f54a6e989caf12a2f9867a))

## [0.88.2](https://github.com/aislopware/better-update/compare/%40better-update%2Fweb%400.88.1...%40better-update%2Fweb%400.88.2) (2026-10-30)

**Note:** Version bump only for package @better-update/web

## [0.88.1](https://github.com/aislopware/better-update/compare/%40better-update%2Fweb%400.88.0...%40better-update%2Fweb%400.88.1) (2026-10-07)

**Note:** Version bump only for package @better-update/web

## [0.88.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fweb%400.87.0...%40better-update%2Fweb%400.88.0) (2026-10-06)

### Features

* count desktop feed checks and downloads ([2907ffd](https://github.com/aislopware/better-update/commit/2907ffdbfbfccf4aa1c68abe9410c519819a3e65))
* make Sparkle binary deltas for macOS releases ([369140c](https://github.com/aislopware/better-update/commit/369140ced5327e26c155d4b31585a88c41b4a9f1))
* serve Windows and Linux desktop builds through the update feeds ([be4fb1e](https://github.com/aislopware/better-update/commit/be4fb1e0e63c2f4f4cd2177c7c4183d759a6ecf5))

## [0.87.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fweb%400.86.0...%40better-update%2Fweb%400.87.0) (2026-10-06)

### Features

* **macos:** ship Developer ID apps through Sparkle, electron-updater and Tauri feeds ([2812157](https://github.com/aislopware/better-update/commit/2812157bf23941fd815df0fdb821b6526cba6682))

## [0.86.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fweb%400.85.0...%40better-update%2Fweb%400.86.0) (2026-10-05)

### Features

* **web:** copy identifiers in place with Kumo InlineCopyText ([7dc0c59](https://github.com/aislopware/better-update/commit/7dc0c593f5e118d7f49fa31bb8bae5b95558a42d))
* **web:** signal a removed passkey to the browser ([e84cdc0](https://github.com/aislopware/better-update/commit/e84cdc0a4b5f1ad742c23243a3223b9f08522a9e))

## [0.85.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fweb%400.84.0...%40better-update%2Fweb%400.85.0) (2026-09-14)

### ⚠ BREAKING CHANGES

* **cli:** @better-update/cli and its @better-update/cli-<platform>
  packages on npm are deprecated and receive no new versions. Install with
  curl -fsSL https://raw.githubusercontent.com/aislopware/better-update/main/install.sh | sh

### Features

* **cli:** stop publishing the CLI to npm ([b16adcd](https://github.com/aislopware/better-update/commit/b16adcd6b199084f48604ee3991712313dfb3c82))

## [0.84.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fweb%400.83.0...%40better-update%2Fweb%400.84.0) (2026-09-13)

### Features

* **web:** adopt the aislopware dot-grid mark ([a687826](https://github.com/aislopware/better-update/commit/a6878267073d639b8f5c7199efc9a4cdae9f45e2)), references [#a493f9](https://github.com/aislopware/better-update/issues/a493f9)

## [0.83.0](https://github.com/aislopware/better-update/compare/%40better-update%2Fweb%400.82.0...%40better-update%2Fweb%400.83.0) (2026-09-12)

### ⚠ BREAKING CHANGES

* **cli:** `@better-update/cli` on npm is now a launcher for the
  platform binary packages (macOS arm64 + Linux only, optional dependencies
  must stay enabled); the CLI itself no longer runs under Node.

### Features

* **cli:** ship the CLI as a bun-compiled standalone binary ([6e83cf7](https://github.com/aislopware/better-update/commit/6e83cf7c236d12969b637e5c19aea47d3f6e382f))
* **credentials:** accept individual App Store Connect API keys without an issuer ID ([e83adcf](https://github.com/aislopware/better-update/commit/e83adcf35808a39b7a7a97628ca357f5998de67b))

### Bug Fixes

* **deps:** update every package to latest and drop account.issuer for better-auth 1.7.3 ([422accf](https://github.com/aislopware/better-update/commit/422accf9abf66d9ebe6a2a6799c0e793df9946c5)), closes [#8209](https://github.com/aislopware/better-update/issues/8209)

## [0.82.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.81.1...%40better-update%2Fweb%400.82.0) (2026-09-11)

### Features

* **build:** attach a universal APK to Android App Bundle builds ([621ff9b](https://github.com/better-update/better-update/commit/621ff9b8afe830ecd1062847d8c03b9b47e72a32))

## [0.81.1](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.81.0...%40better-update%2Fweb%400.81.1) (2026-08-29)

**Note:** Version bump only for package @better-update/web

## [0.81.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.80.0...%40better-update%2Fweb%400.81.0) (2026-08-23)

### Features

* **server:** upgrade to better-auth 1.7 ([f57c0c7](https://github.com/better-update/better-update/commit/f57c0c797217970e41654ce2cd2bc51874e4c5aa))
* **web:** adopt React Compiler and drop manual memoization ([9b64700](https://github.com/better-update/better-update/commit/9b647000b0c0c51d6b8f11ac5095632f3ad6a7c6))

## [0.80.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.79.2...%40better-update%2Fweb%400.80.0) (2026-08-23)

### Features

* **web:** rebuild the login hero globe on three.js ([374af0f](https://github.com/better-update/better-update/commit/374af0fd875a70baa361f69f74d7c534aa62f49c))

### Bug Fixes

* **web:** append the hero-globe colour probe via appendChild ([a073e88](https://github.com/better-update/better-update/commit/a073e885d3254a4a8961359a302828d5162f7226))

## [0.79.2](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.79.1...%40better-update%2Fweb%400.79.2) (2026-08-19)

### Bug Fixes

* **web:** run the account-key ceremony off the main thread ([f2f6c61](https://github.com/better-update/better-update/commit/f2f6c61aa5822c679ad9a891b33570c87cb1bc0a))

## [0.79.1](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.79.0...%40better-update%2Fweb%400.79.1) (2026-08-19)

### Bug Fixes

* **ui:** reconcile the app's surfaces with kumo 2.9.2 through 2.11 ([84c5a82](https://github.com/better-update/better-update/commit/84c5a82061c9d77d50ea6f52413c5c4875c78623))

## [0.79.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.78.0...%40better-update%2Fweb%400.79.0) (2026-08-19)

### Features

* cut over to effect 4.0.0-rc.110 and update every workspace dependency ([3082ecb](https://github.com/better-update/better-update/commit/3082ecb9ff6e6a9b43b23dde30968c2f0956f62d))

## [0.78.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.77.0...%40better-update%2Fweb%400.78.0) (2026-08-18)

### Features

* **web:** surface the OTA update sourcemap on the update detail page ([4e61987](https://github.com/better-update/better-update/commit/4e61987e70e22273fa00c1af559cce64b92f6c47))

## [0.77.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.76.0...%40better-update%2Fweb%400.77.0) (2026-08-18)

### Features

* manage macOS signing certificates as a first-class credential type ([1db1328](https://github.com/better-update/better-update/commit/1db132849d1bab9526cd343b1c4ededbc172979c))

## [0.76.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.75.1...%40better-update%2Fweb%400.76.0) (2026-08-18)

### Features

* track bundle delivery in Analytics Engine and surface read failures ([8907dfa](https://github.com/better-update/better-update/commit/8907dfaabe973894f94fc7954ea90d2224718554))

## [0.75.1](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.75.0...%40better-update%2Fweb%400.75.1) (2026-08-15)

**Note:** Version bump only for package @better-update/web

## [0.75.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.74.4...%40better-update%2Fweb%400.75.0) (2026-08-11)

### Features

* **web:** show the native build number in the builds list ([016bd08](https://github.com/better-update/better-update/commit/016bd0819d2d984342f167d2c8c3db4a858740ce))

## [0.74.4](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.74.3...%40better-update%2Fweb%400.74.4) (2026-08-09)

### Bug Fixes

* **web:** keep layout route context while a pending navigation loads ([ce682ae](https://github.com/better-update/better-update/commit/ce682ae3ec5d223fcdc1fa81e4807866e5c8e431))

## [0.74.3](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.74.2...%40better-update%2Fweb%400.74.3) (2026-08-09)

### Bug Fixes

* **web:** stop the root route crashing during pending navigations ([0540431](https://github.com/better-update/better-update/commit/0540431528309ebf437c3f19c1f1177707304798))

## [0.74.2](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.74.1...%40better-update%2Fweb%400.74.2) (2026-08-09)

### Bug Fixes

* **web:** stop the primary table column collapsing on narrow screens ([b4896f3](https://github.com/better-update/better-update/commit/b4896f3c14cd4575862723afdfed60d1123016d7))

## [0.74.1](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.74.0...%40better-update%2Fweb%400.74.1) (2026-08-09)

**Note:** Version bump only for package @better-update/web

## [0.74.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.73.0...%40better-update%2Fweb%400.74.0) (2026-08-09)

### Features

* require the Android keystore certificate expiry ([ee219b8](https://github.com/better-update/better-update/commit/ee219b8d188d5ba77be537a280aca337a2beec18))

## [0.73.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.72.2...%40better-update%2Fweb%400.73.0) (2026-08-09)

### Features

* record and surface Android keystore certificate expiry ([ef7b5c4](https://github.com/better-update/better-update/commit/ef7b5c42946a502d2bb1dcf97258984d618a7557))
* **web:** list Android upload keystores on the org credentials page ([2fb20bc](https://github.com/better-update/better-update/commit/2fb20bcac157f97d0b74b3c4580bbe5004dfb9a3))

## [0.72.2](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.72.1...%40better-update%2Fweb%400.72.2) (2026-08-09)

### Bug Fixes

* publish updates by projectId, not the Expo slug ([54b799d](https://github.com/better-update/better-update/commit/54b799da7f27895ff2f0ceb4981ac0c27b407de4))

## [0.72.1](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.72.0...%40better-update%2Fweb%400.72.1) (2026-08-09)

### Bug Fixes

* **web:** let a short recent-list fill the panel it was stretched to ([039f264](https://github.com/better-update/better-update/commit/039f264944c961b253ba4d3285dc56fa1ffdf796))

## [0.72.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.71.2...%40better-update%2Fweb%400.72.0) (2026-08-09)

### Features

* **web:** reveal an env value with Kumo's sensitive input ([265f007](https://github.com/better-update/better-update/commit/265f007cde6a064ba3736ba4b1921880c37cc8a6))

### Bug Fixes

* **ui:** make a row that says it truncates actually do it ([56bc865](https://github.com/better-update/better-update/commit/56bc8654e1e4dabe716d8e79839fb53d24968654))
* **web:** say the compatibility matrix out loud ([35d3ed4](https://github.com/better-update/better-update/commit/35d3ed41714c98281f98f5176d25ed9c15e698c0))
* **web:** size a badge's icon, and drop the attribute that was meant to ([d631749](https://github.com/better-update/better-update/commit/d63174974ec19d9d093f024508cbc82408870264))
* **web:** stop opening a popup from scrolling the page away ([f7899b6](https://github.com/better-update/better-update/commit/f7899b6db203e3803d40864e7d962b7337fdd5d0))

## [0.71.2](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.71.1...%40better-update%2Fweb%400.71.2) (2026-08-09)

### Bug Fixes

* **web:** give the filter strip's outline room to sit in ([68dac87](https://github.com/better-update/better-update/commit/68dac876c6a6c84f360b160164442e97caa397a0))

## [0.71.1](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.71.0...%40better-update%2Fweb%400.71.1) (2026-08-09)

### Bug Fixes

* **web:** give the phone back its sidebar ([06c0976](https://github.com/better-update/better-update/commit/06c09762d8b6682f9285e544657fed00923b2b09))

## [0.71.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.70.0...%40better-update%2Fweb%400.71.0) (2026-08-09)

### Features

* **ui:** wire Kumo as the UI foundation ([bbd4862](https://github.com/better-update/better-update/commit/bbd4862a8194ee48af07c558eb0de22b94b1b26c))
* **web:** bring delete confirmations up to Kumo's block ([1ee66ec](https://github.com/better-update/better-update/commit/1ee66eca55cb97e1d58655e0a710366d200b6c37))
* **web:** carry the runtime into the list it opens ([023b900](https://github.com/better-update/better-update/commit/023b9002febcb03c10f12a75672d0b41e14ad8af))
* **web:** derive every design token from Kumo's palette and scale ([6e450bb](https://github.com/better-update/better-update/commit/6e450bb0e6728d7dfa7fdd304c842f042f11f9b6))
* **web:** flag the runtime only one platform ever shipped ([1c2a209](https://github.com/better-update/better-update/commit/1c2a20932965f31a6c95db1d640e2eeb04365b95))
* **web:** give a wrong URL a page instead of two words ([757ebfc](https://github.com/better-update/better-update/commit/757ebfca70181b70ae93376eee3972dd3b315b23))
* **web:** give every project row its own month ([38806b3](https://github.com/better-update/better-update/commit/38806b3010c81a6e0ec005910ce9faabe32e3ec1))
* **web:** make an audit row lead to the thing it describes ([dc9fe8e](https://github.com/better-update/better-update/commit/dc9fe8e82b61fb71c0080bdf12c50d1e5cf2cb04))
* **web:** move buttons, links and spinners onto Kumo ([2c1abde](https://github.com/better-update/better-update/commit/2c1abdef54980b70f4ac4f98c548a29edd9e73af))
* **web:** open the dashboard on what shipped, not on four numbers ([6d5903f](https://github.com/better-update/better-update/commit/6d5903f0444f7f0c49396eee417c8f0dd9149564))
* **web:** put the theme in the account menu ([4be20e9](https://github.com/better-update/better-update/commit/4be20e90a099037e9ff34abf7eae20d99a2ac42e))
* **web:** rebuild the projects list as Cloudflare card rows ([973da07](https://github.com/better-update/better-update/commit/973da076780e96c34a4158ae91682da3562dc6f2))
* **web:** say which channels serve a branch and when it last shipped ([dcf6aa1](https://github.com/better-update/better-update/commit/dcf6aa1550bbcb00b6a5e0f3d4fb7bff632859f0))
* **web:** show what a channel is serving ([67a9fe2](https://github.com/better-update/better-update/commit/67a9fe21b5e4cb110b2f7e428a49c6a14e32457c))

### Bug Fixes

* **ui:** give the dialog header its bottom edge ([c5f6792](https://github.com/better-update/better-update/commit/c5f67925e7c1a82addc39dd82362f001ea677b31))
* **web:** give menu items their icon gap ([60218aa](https://github.com/better-update/better-update/commit/60218aa36af46b42435f45a0b47cefa9eaaa49ef))
* **web:** give the project members page its heading while it loads ([31f5235](https://github.com/better-update/better-update/commit/31f52351041c1c27d911c4f1f165b078edaa8ad1))
* **web:** keep the filter card's edges off the focus guards ([4e4f33c](https://github.com/better-update/better-update/commit/4e4f33cf657c22ab18708636da5f7df0532736c2))
* **web:** retarget the leftovers of the pre-Kumo markup ([add2fb7](https://github.com/better-update/better-update/commit/add2fb77b6a5ffc52e5135cbdc67926aa06ff07d))
* **web:** stop the filter popover's search row squaring off its frame ([1f06284](https://github.com/better-update/better-update/commit/1f06284c6c40ee88c31b9800e750d333264cd2c4))
* **web:** stop the submissions list promising outcomes it cannot show ([0b12759](https://github.com/better-update/better-update/commit/0b1275909b3352cb8face6e18c2b1c72008c024c))
* **web:** stop two dates printing over each other on the activity axis ([4be6f16](https://github.com/better-update/better-update/commit/4be6f1602dde2677f81475059a51d7b76589161e))

## [0.70.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.69.1...%40better-update%2Fweb%400.70.0) (2026-08-03)

### Features

* **devices:** surface Apple-portal sync state as a banner and filter ([1cfb215](https://github.com/better-update/better-update/commit/1cfb2154da569ccaaf6b7fe41f8855435e0c7a84))
* **members:** carry an org-wide all-projects grant on invitations ([f21cf66](https://github.com/better-update/better-update/commit/f21cf66b503b1a2306c8f7ede308771611352947))

## [0.69.1](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.69.0...%40better-update%2Fweb%400.69.1) (2026-07-29)

### Bug Fixes

* **ui:** hold the dialog backdrop at zero opacity until it unmounts ([673d47f](https://github.com/better-update/better-update/commit/673d47f7351cd0ed7e4bbfa9b07c3b85ae489514))

## [0.69.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.68.0...%40better-update%2Fweb%400.69.0) (2026-07-27)

### Features

* **config:** render deployment identity from untracked BU_* values ([1ed97dd](https://github.com/better-update/better-update/commit/1ed97ddfba1d051f8fcf24de3f876a2b03cd796a))

### Bug Fixes

* **web:** label the robot edit dialog's name input ([3fec31b](https://github.com/better-update/better-update/commit/3fec31b26c0ced450ed14f0b049b5a909d4ebf57))

## [0.68.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.67.1...%40better-update%2Fweb%400.68.0) (2026-07-27)

### Features

* **ui:** replace sonner with the Base UI toast component ([6723fa6](https://github.com/better-update/better-update/commit/6723fa6dbcceb5e4eac3fe698d54f5a832d2eeda))

## [0.67.1](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.67.0...%40better-update%2Fweb%400.67.1) (2026-07-27)

**Note:** Version bump only for package @better-update/web

## [0.67.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.66.0...%40better-update%2Fweb%400.67.0) (2026-07-19)

### Features

* **web:** graphite visual overhaul ([6189cbf](https://github.com/better-update/better-update/commit/6189cbf44860f1e3144d0cd77e5cd4f8bc9d7a6b))

## [0.66.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.65.1...%40better-update%2Fweb%400.66.0) (2026-07-16)

### Features

* org-wide project membership managed from the members screen ([c31bb7d](https://github.com/better-update/better-update/commit/c31bb7d4d05fa45d5926e5fb33905483d8b4bbe1))

### Bug Fixes

* **web:** size row-action menus to their labels instead of the trigger width ([c1ee7c1](https://github.com/better-update/better-update/commit/c1ee7c13407745cc6e13baab91479a3e1e2f47a5))

## [0.65.1](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.65.0...%40better-update%2Fweb%400.65.1) (2026-07-16)

### Bug Fixes

* **web:** navigate to all projects and keep switcher feedback while changing organization ([2eefe28](https://github.com/better-update/better-update/commit/2eefe2873eafdf5895d5a17596df3ef01740099a))

## [0.65.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.64.3...%40better-update%2Fweb%400.65.0) (2026-07-16)

### Features

* server-side pagination, search and name embedding across all lists and pickers ([eb9f82b](https://github.com/better-update/better-update/commit/eb9f82bcd98093b922b0eb13c530e68643b55b7b))

## [0.64.3](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.64.2...%40better-update%2Fweb%400.64.3) (2026-07-15)

**Note:** Version bump only for package @better-update/web

## [0.64.2](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.64.1...%40better-update%2Fweb%400.64.2) (2026-07-14)

### Bug Fixes

* **server:** never serve embedded baselines as OTA updates ([cfb655c](https://github.com/better-update/better-update/commit/cfb655c91f6b67b28cf0234c86b60b4af1a34fd9))

## [0.64.1](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.64.0...%40better-update%2Fweb%400.64.1) (2026-07-13)

### Bug Fixes

* **web:** clarify debug symbols description ([87745a0](https://github.com/better-update/better-update/commit/87745a0539bea47fb6239f49e42f951a93fac9a2))
* **web:** recover from TanStack Router undefined-throw white pages ([9159aab](https://github.com/better-update/better-update/commit/9159aab900979286c009cfcc40d8971c744719bb)), references [TanStack/router#7741](https://github.com/TanStack/router/issues/7741)

## [0.64.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.63.0...%40better-update%2Fweb%400.64.0) (2026-07-09)

### Features

* **debug-symbols:** capture and store dSYMs, R8 mappings, and JS sourcemaps for crash symbolication ([b6135b0](https://github.com/better-update/better-update/commit/b6135b0260f8c12b9d2770e9b304338b8ba1a4ac))

## [0.63.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.62.0...%40better-update%2Fweb%400.63.0) (2026-07-09)

### Features

* **credentials:** org-wide all-projects bindings and compact project chips ([4ee6da8](https://github.com/better-update/better-update/commit/4ee6da8fa08dd47181c4dd44c47c1bc4f8356eba))

## [0.62.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.61.0...%40better-update%2Fweb%400.62.0) (2026-07-09)

### Features

* **web:** paginate long lists at 20 per page and render CLI commands in empty states ([60aa286](https://github.com/better-update/better-update/commit/60aa286813f686e8653493af15d7482ea6598b66))

## [0.61.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.60.0...%40better-update%2Fweb%400.61.0) (2026-07-08)

### Features

* migrate dashboard to shadcn base-ui and purge coss/ui ([ee53d73](https://github.com/better-update/better-update/commit/ee53d73937502be27af11b38f62164a1c309c935)), references [#626](https://github.com/better-update/better-update/issues/626)

## [0.60.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.59.0...%40better-update%2Fweb%400.60.0) (2026-07-08)

### Features

* **web:** edit robot name and role together in one dialog ([1a02684](https://github.com/better-update/better-update/commit/1a0268469c2acd258055aa45119206e16fcf4350))

## [0.59.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.58.0...%40better-update%2Fweb%400.59.0) (2026-07-08)

### Features

* **robots:** allow renaming and role changes with audit logging ([dde4d2f](https://github.com/better-update/better-update/commit/dde4d2f3faf9adbfeb9f9f8e27fe6d5a4c1bf782))

## [0.58.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.57.4...%40better-update%2Fweb%400.58.0) (2026-07-08)

### ⚠ BREAKING CHANGES

* **authz:** robot-accounts API responses drop hasBearer and require
  project/role/bearer; CLIs at or below 0.59.1 fail to decode them.

### Features

* **authz:** drop legacy robot accounts for good ([7ee6545](https://github.com/better-update/better-update/commit/7ee6545638e576c7dda7425b072e0ea730b2255c))

## [0.57.4](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.57.3...%40better-update%2Fweb%400.57.4) (2026-07-06)

### Bug Fixes

* **web:** name account-key recipients after their owning member ([0bbcf38](https://github.com/better-update/better-update/commit/0bbcf38cb93a1376ac740b65e32dccb4a1a7b97b))

## [0.57.3](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.57.2...%40better-update%2Fweb%400.57.3) (2026-07-06)

### Bug Fixes

* **web:** vault-access headings and recipient owner column ([285b1b0](https://github.com/better-update/better-update/commit/285b1b0567d1802717eb17df4bf95cbbbb76f6c1))

## [0.57.2](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.57.1...%40better-update%2Fweb%400.57.2) (2026-07-06)

### Bug Fixes

* **web:** friendly env-unlock errors and env-vault recipients on vault access ([76e2e1c](https://github.com/better-update/better-update/commit/76e2e1c80446ca3b3280162af5b63f6a8703b21a))

## [0.57.1](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.57.0...%40better-update%2Fweb%400.57.1) (2026-07-04)

**Note:** Version bump only for package @better-update/web

## [0.57.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.56.0...%40better-update%2Fweb%400.57.0) (2026-07-04)

**Note:** Version bump only for package @better-update/web

## [0.56.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.55.0...%40better-update%2Fweb%400.56.0) (2026-07-04)

**Note:** Version bump only for package @better-update/web

## [0.55.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.54.0...%40better-update%2Fweb%400.55.0) (2026-07-04)

**Note:** Version bump only for package @better-update/web

## [0.54.0](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.53.3...%40better-update%2Fweb%400.54.0) (2026-07-04)

**Note:** Version bump only for package @better-update/web

## [0.53.3](https://github.com/better-update/better-update/compare/%40better-update%2Fweb%400.53.2...%40better-update%2Fweb%400.53.3) (2026-07-03)

**Note:** Version bump only for package @better-update/web

## [0.53.2](https://github.com/better-update/better-update/compare/@better-update/web@0.53.1...@better-update/web@0.53.2) (2026-07-02)

### Bug Fixes

* **web:** resolve member select label instead of raw id ([38d27fb](https://github.com/better-update/better-update/commit/38d27fbc49b6b8fc4be637b22cec565953e1de8b))

## [0.53.1](https://github.com/better-update/better-update/compare/@better-update/web@0.53.0...@better-update/web@0.53.1) (2026-07-02)

**Note:** Version bump only for package @better-update/web

## [0.53.0](https://github.com/better-update/better-update/compare/@better-update/web@0.52.0...@better-update/web@0.53.0) (2026-07-02)

### Features

* **auth:** object-scope credentials and harden IAM authorization ([0b4d047](https://github.com/better-update/better-update/commit/0b4d0479a54a0c78f1ea4e9110d7681288a7a4da))

## [0.52.0](https://github.com/better-update/better-update/compare/@better-update/web@0.51.0...@better-update/web@0.52.0) (2026-07-02)

### Features

* **auth:** consolidate API key + identity into org-owned robot accounts ([ae5dcd5](https://github.com/better-update/better-update/commit/ae5dcd5c70062ebc98af6407ccb35b197853dbff))
* **auth:** harden robot accounts post-audit ([c667ad1](https://github.com/better-update/better-update/commit/c667ad1b420717fb7826d0e3fc5a54b01dcb71ed))

## [0.51.0](https://github.com/better-update/better-update/compare/@better-update/web@0.50.3...@better-update/web@0.51.0) (2026-07-01)

### Features

* **submit:** idempotent iOS submit + metadata-complete status ([947961d](https://github.com/better-update/better-update/commit/947961d70154fa7947cfed6383bbf623dd128a8b))

## [0.50.3](https://github.com/better-update/better-update/compare/@better-update/web@0.50.2...@better-update/web@0.50.3) (2026-07-01)

**Note:** Version bump only for package @better-update/web

## [0.50.2](https://github.com/better-update/better-update/compare/@better-update/web@0.50.1...@better-update/web@0.50.2) (2026-07-01)

### Bug Fixes

* **web:** wrap long env var labels to match description ([4416100](https://github.com/better-update/better-update/commit/44161007b69c79c913573a98c5f96aa92ab825bf))

## [0.50.1](https://github.com/better-update/better-update/compare/@better-update/web@0.50.0...@better-update/web@0.50.1) (2026-07-01)

### Bug Fixes

* **web:** wrap long env var descriptions instead of overflowing ([0cb3910](https://github.com/better-update/better-update/commit/0cb39104f8d59206fa524e5cd7298ee6c569e881))

## [0.50.0](https://github.com/better-update/better-update/compare/@better-update/web@0.49.0...@better-update/web@0.50.0) (2026-07-01)

### Features

* allow setting organization logo/avatar (BU-15) ([be56cb6](https://github.com/better-update/better-update/commit/be56cb6f64b40a9393767e26ddc8771e83979d6a))

## [0.49.0](https://github.com/better-update/better-update/compare/@better-update/web@0.48.2...@better-update/web@0.49.0) (2026-07-01)

### Features

* add per-variable env var documentation (label/description) ([044cdc1](https://github.com/better-update/better-update/commit/044cdc1b1706b23cc266961169ca9ae75228a90e))

## [0.48.2](https://github.com/better-update/better-update/compare/@better-update/web@0.48.1...@better-update/web@0.48.2) (2026-07-01)

### Bug Fixes

* **web:** show human-readable labels in the audit log action column ([da57283](https://github.com/better-update/better-update/commit/da57283167d2a3bdeca11a5925de412afc532ae4))

## [0.48.1](https://github.com/better-update/better-update/compare/@better-update/web@0.48.0...@better-update/web@0.48.1) (2026-06-30)

### Bug Fixes

* **web:** truncate long submission error in the list ([ac0895e](https://github.com/better-update/better-update/commit/ac0895eb557f8f68ba28671a01de345848b6c95e))

## [0.48.0](https://github.com/better-update/better-update/compare/@better-update/web@0.47.1...@better-update/web@0.48.0) (2026-06-30)

### Features

* **web:** label ASC API key table first column "Identifier" ([8be300b](https://github.com/better-update/better-update/commit/8be300b257eb09beebaccad96961a94d804ca6df))

## [0.47.1](https://github.com/better-update/better-update/compare/@better-update/web@0.47.0...@better-update/web@0.47.1) (2026-06-29)

### Bug Fixes

* **web:** re-prompt passkey step-up inline instead of 403 dead-end ([67f48a6](https://github.com/better-update/better-update/commit/67f48a64bf22a6b82a0bac11a801199fa98fd15b))

## [0.47.0](https://github.com/better-update/better-update/compare/@better-update/web@0.46.3...@better-update/web@0.47.0) (2026-06-29)

### Features

* **vault:** env-vault default + browser self-enroll & admin grant ([9218872](https://github.com/better-update/better-update/commit/92188721387b8ad2f148391d0922f6f65aefb0ae))

## [0.46.3](https://github.com/better-update/better-update/compare/@better-update/web@0.46.2...@better-update/web@0.46.3) (2026-06-29)

### Bug Fixes

* **web:** prefill env-var edit form with current decrypted value ([b074a09](https://github.com/better-update/better-update/commit/b074a092aa8e50004700e9288efe69edfefb9480))

## [0.46.2](https://github.com/better-update/better-update/compare/@better-update/web@0.46.1...@better-update/web@0.46.2) (2026-06-29)

### Bug Fixes

* **web:** align passkey dialog body with DialogPanel ([cd7f6e0](https://github.com/better-update/better-update/commit/cd7f6e061498605b9a1b6ef751e44ed0c6c9b875))

## [0.46.1](https://github.com/better-update/better-update/compare/@better-update/web@0.46.0...@better-update/web@0.46.1) (2026-06-29)

### Bug Fixes

* **web:** scope passkey enrollment to the vault origin ([c5f8a0c](https://github.com/better-update/better-update/commit/c5f8a0c812470cc09729143f80a8467458b4d50a))

## [0.46.0](https://github.com/better-update/better-update/compare/@better-update/web@0.45.0...@better-update/web@0.46.0) (2026-06-29)

### Features

* **web:** passkey management page + smarter env-vault unlock prompts ([cdad01d](https://github.com/better-update/better-update/commit/cdad01dffab357cfadc90f06acd4ee18c618a28e))

## [0.45.0](https://github.com/better-update/better-update/compare/@better-update/web@0.44.1...@better-update/web@0.45.0) (2026-06-29)

### Features

* **web:** browser env-vault unlock + E2E env CRUD UI on the vault origin ([ed0db93](https://github.com/better-update/better-update/commit/ed0db937876f74b30644228102c13e5d6cf6cbee))

## [0.44.1](https://github.com/better-update/better-update/compare/@better-update/web@0.44.0...@better-update/web@0.44.1) (2026-06-26)

**Note:** Version bump only for package @better-update/web

## [0.44.0](https://github.com/better-update/better-update/compare/@better-update/web@0.43.0...@better-update/web@0.44.0) (2026-06-25)

### Features

* add project logo upload to the portal ([c0f5002](https://github.com/better-update/better-update/commit/c0f5002999a476e3bb16016926e2e55af700b41e))

## [0.43.0](https://github.com/better-update/better-update/compare/@better-update/web@0.42.1...@better-update/web@0.43.0) (2026-06-23)

### Features

* **projects:** archive/unarchive with read-only enforcement (BU-2) ([d677f49](https://github.com/better-update/better-update/commit/d677f49176580a95aacde53495fd81dedc88ac7f)) - by @trancong12102

## [0.42.1](https://github.com/better-update/better-update/compare/@better-update/web@0.42.0...@better-update/web@0.42.1) (2026-06-18)

### Bug Fixes

* repoint better-update.dev to updates.jmango360.dev ([3f36350](https://github.com/better-update/better-update/commit/3f36350247d4be30c8fc7bf803b136b112aa75ef)) - by @trancong12102

## [0.42.0](https://github.com/better-update/better-update/compare/@better-update/web@0.41.2...@better-update/web@0.42.0) (2026-06-17)

### Features

* add Apple push/pay/pass-type cert vault + iOS dev-build install link ([95228b5](https://github.com/better-update/better-update/commit/95228b5f15b4b96ec227ae43c4ae6f3ace862349)) - by @trancong12102

## [0.41.2](https://github.com/better-update/better-update/compare/@better-update/web@0.41.1...@better-update/web@0.41.2) (2026-06-17)

**Note:** Version bump only for package @better-update/web

## [0.41.1](https://github.com/better-update/better-update/compare/@better-update/web@0.41.0...@better-update/web@0.41.1) (2026-06-11)

### Bug Fixes

* **web:** cross-page UI audit — fix latent bugs and align pages to house style ([b04cdcc](https://github.com/better-update/better-update/commit/b04cdcc61fabaea2ce5abb8c416fdb88bfd48c6a)) - by @trancong12102

## [0.41.0](https://github.com/better-update/better-update/compare/@better-update/web@0.40.2...@better-update/web@0.41.0) (2026-06-11)

### Features

* **web:** redesign channel details page ([6c0bf8c](https://github.com/better-update/better-update/commit/6c0bf8c2f23e419e9f739e83235f21afefa3e1f0)) - by @trancong12102

## [0.40.2](https://github.com/better-update/better-update/compare/@better-update/web@0.40.1...@better-update/web@0.40.2) (2026-06-11)

### Bug Fixes

* **web:** hide delete action for built-in channels in channels list ([b4a5036](https://github.com/better-update/better-update/commit/b4a5036b0b82c895869b69a372bb3122e44af426)) - by @trancong12102

## [0.40.1](https://github.com/better-update/better-update/compare/@better-update/web@0.40.0...@better-update/web@0.40.1) (2026-06-11)

### Bug Fixes

* **web:** align frame titles above card tables to the table column rail ([3f0a2eb](https://github.com/better-update/better-update/commit/3f0a2ebe711cb26243a98f6cce12a55994ec9b84)) - by @trancong12102

## [0.40.0](https://github.com/better-update/better-update/compare/@better-update/web@0.39.1...@better-update/web@0.40.0) (2026-06-11)

### Features

* **web:** polish dashboard list views and add server-side search ([299260e](https://github.com/better-update/better-update/commit/299260ef7634cf4064e0f71f6321bd3b4aea50a5)) - by @trancong12102
* **web:** standardize table shells on Frame and polish detail pages ([a3e6534](https://github.com/better-update/better-update/commit/a3e6534919383f3aa45ce81fcb81c0de867ac736)) - by @trancong12102

## [0.39.1](https://github.com/better-update/better-update/compare/@better-update/web@0.39.0...@better-update/web@0.39.1) (2026-06-10)

### Bug Fixes

* **web:** surface API errors instead of an infinite skeleton on 403 ([49d3b9b](https://github.com/better-update/better-update/commit/49d3b9bcb4d4c4ace4cb09ae89bf94ea89141139)) - by @trancong12102

## [0.39.0](https://github.com/better-update/better-update/compare/@better-update/web@0.38.3...@better-update/web@0.39.0) (2026-06-10)

### Features

* **vault:** bind IAM lifecycle to credential-vault recipients ([f15b1e4](https://github.com/better-update/better-update/commit/f15b1e46dc4fa192dd4b2d688fcb7ffb9279de0b)) - by @trancong12102

## [0.38.3](https://github.com/better-update/better-update/compare/@better-update/web@0.38.2...@better-update/web@0.38.3) (2026-06-10)

**Note:** Version bump only for package @better-update/web

## [0.38.2](https://github.com/better-update/better-update/compare/@better-update/web@0.38.1...@better-update/web@0.38.2) (2026-06-10)

**Note:** Version bump only for package @better-update/web

## [0.38.1](https://github.com/better-update/better-update/compare/@better-update/web@0.38.0...@better-update/web@0.38.1) (2026-06-09)

**Note:** Version bump only for package @better-update/web

## [0.38.0](https://github.com/better-update/better-update/compare/@better-update/web@0.37.0...@better-update/web@0.38.0) (2026-06-08)

### Features

* **web:** add Apple team selector + sync status to device dialogs ([46e5d97](https://github.com/better-update/better-update/commit/46e5d97ef173d57b2d254df14261625c050ae830)) - by @trancong12102

## [0.37.0](https://github.com/better-update/better-update/compare/@better-update/web@0.36.0...@better-update/web@0.37.0) (2026-06-08)

### Features

* **credentials:** capture & display Google service-account client_id (EAS parity) ([e14e8f7](https://github.com/better-update/better-update/commit/e14e8f70352f542cb2700384e83795f2eff4d72b)) - by @trancong12102

## [0.36.0](https://github.com/better-update/better-update/compare/@better-update/web@0.35.0...@better-update/web@0.36.0) (2026-06-08)

### Features

* **web:** show Android keystore type in its own column ([b881ede](https://github.com/better-update/better-update/commit/b881ede0adeb66cacd065c7ce7e8f2949e9d9c50)) - by @trancong12102

## [0.35.0](https://github.com/better-update/better-update/compare/@better-update/web@0.34.0...@better-update/web@0.35.0) (2026-06-08)

### Features

* **credentials:** store & show Android keystore type (JKS/PKCS12) ([20cd16c](https://github.com/better-update/better-update/commit/20cd16cf3ac9cc5f1e9acec9cddfb5dbef851a8e)) - by @trancong12102

## [0.34.0](https://github.com/better-update/better-update/compare/@better-update/web@0.33.0...@better-update/web@0.34.0) (2026-06-08)

### Features

* **web:** add copy buttons across dashboard identifier surfaces ([b14598a](https://github.com/better-update/better-update/commit/b14598afbedfd65bff82e2add7d9324092a254d3)) - by @trancong12102

## [0.33.0](https://github.com/better-update/better-update/compare/@better-update/web@0.32.0...@better-update/web@0.33.0) (2026-06-07)

### Features

* **web:** enrich credential, audit-log & vault dashboard surfaces ([e8b9634](https://github.com/better-update/better-update/commit/e8b963402dcb2f000efb447373352eb1d2e3d701)) - by @trancong12102

## [0.32.0](https://github.com/better-update/better-update/compare/@better-update/web@0.31.0...@better-update/web@0.32.0) (2026-06-05)

### Features

* **environments:** user-defined environments + built-in dev/preview/production lock ([a647410](https://github.com/better-update/better-update/commit/a647410b7f4865c2a797f0b8c5d04add0b74fa96)) - by @trancong12102

### Bug Fixes

* **web:** wrap empty states in card to restore bordered surface ([997cef4](https://github.com/better-update/better-update/commit/997cef416e3e658d655d16648522709a5f5f8a0b)) - by @trancong12102

## [0.31.0](https://github.com/better-update/better-update/compare/@better-update/web@0.30.0...@better-update/web@0.31.0) (2026-06-05)

### Features

* **ui:** sync components with coss upstream ([1b05769](https://github.com/better-update/better-update/commit/1b057697b2161b835bda59f70a922a7711a4df6e)) - by @trancong12102

## [0.30.0](https://github.com/better-update/better-update/compare/@better-update/web@0.29.0...@better-update/web@0.30.0) (2026-06-05)

### Features

* **web:** add read-only policy view dialog, fix policy builder layout ([65dcba6](https://github.com/better-update/better-update/commit/65dcba680c38a3b1e25730f365e48cc64e83e7af)) - by @trancong12102

## [0.29.0](https://github.com/better-update/better-update/compare/@better-update/web@0.28.0...@better-update/web@0.29.0) (2026-06-04)

### ⚠ BREAKING CHANGES

* **authz:** authz model replaced (organization_role/environment_grant dropped,
no migration); api-keys and non-owner members are default-deny until a policy is
attached; member.role is owner|member only. Prod data is wiped before deploy.

### Features

* **authz:** unify better-auth and IAM into a single policy gate ([92a3cf2](https://github.com/better-update/better-update/commit/92a3cf21a461aabb61d84d20ba11e781bcec21aa)) - by @trancong12102

### Bug Fixes

* **web:** add missing document-title labels for top-level routes ([a2e4e65](https://github.com/better-update/better-update/commit/a2e4e65c8842d8941b414401611659b1f8f483f6)) - by @trancong12102
* **web:** move roles page from /settings/roles to top-level /roles ([e290107](https://github.com/better-update/better-update/commit/e2901078493646defc90e24d6c66b00dd6470f2f)) - by @trancong12102

## [0.28.0](https://github.com/better-update/better-update/compare/@better-update/web@0.27.0...@better-update/web@0.28.0) (2026-06-03)

### Features

* **web:** simplify onboarding account display to signed-in line ([1e3143e](https://github.com/better-update/better-update/commit/1e3143e4374ced27663bcae003fb67b42090e3a1)) - by @trancong12102

## [0.27.0](https://github.com/better-update/better-update/compare/@better-update/web@0.26.0...@better-update/web@0.27.0) (2026-06-03)

### Features

* **web:** dock onboarding account menu into card footer ([9f097e7](https://github.com/better-update/better-update/commit/9f097e7dbb39f6c375ce5a09f3a5a853d9cac2ba)) - by @trancong12102

## [0.26.0](https://github.com/better-update/better-update/compare/@better-update/web@0.25.0...@better-update/web@0.26.0) (2026-06-03)

### Features

* **web:** show current account and logout on onboarding ([5f717fa](https://github.com/better-update/better-update/commit/5f717fac9fc23627cf3fa4c5b0a84201157b52c3)) - by @trancong12102

## [0.25.0](https://github.com/better-update/better-update/compare/@better-update/web@0.24.2...@better-update/web@0.25.0) (2026-06-03)

### Features

* **server:** add IAM-style authz with roles and per-scope ABAC grants ([a2cfd9c](https://github.com/better-update/better-update/commit/a2cfd9c4ef4f3aa2d69e3542c61074eda85cd54c)) - by @trancong12102

### Bug Fixes

* **web:** regenerate routeTree.gen.ts from clean build ([139c4e2](https://github.com/better-update/better-update/commit/139c4e26f547082adf2d8a8f400c4f1d1fd2bacf)) - by @trancong12102

## [0.24.2](https://github.com/better-update/better-update/compare/@better-update/web@0.24.1...@better-update/web@0.24.2) (2026-06-03)

### Bug Fixes

* **web:** use FramePanel layout for pending-approval card ([1efe962](https://github.com/better-update/better-update/commit/1efe962230ddb072f65c47588a5fefc522011b3e)) - by @trancong12102

## [0.24.1](https://github.com/better-update/better-update/compare/@better-update/web@0.24.0...@better-update/web@0.24.1) (2026-06-03)

**Note:** Version bump only for package @better-update/web

## [0.24.0](https://github.com/better-update/better-update/compare/@better-update/web@0.23.0...@better-update/web@0.24.0) (2026-06-02)

### Features

* **auth:** superadmin-gated user approval for dev phase ([69f97e3](https://github.com/better-update/better-update/commit/69f97e3ab39436f97decd3fca454d63e9ec794bb)) - by @trancong12102

## [0.23.0](https://github.com/better-update/better-update/compare/@better-update/web@0.22.1...@better-update/web@0.23.0) (2026-06-01)

### Features

* **auth:** add Google OAuth sign-in alongside GitHub ([3606f0b](https://github.com/better-update/better-update/commit/3606f0be72e8b16031411dd71391af552ddecdc0)) - by @trancong12102

## [0.22.1](https://github.com/better-update/better-update/compare/@better-update/web@0.22.0...@better-update/web@0.22.1) (2026-06-01)

### Bug Fixes

* **lint:** use default node:path import for oxlint 1.67 import-style ([3983aba](https://github.com/better-update/better-update/commit/3983aba521b86b54813c7756b99ed4d8ef39627e)) - by @trancong12102
* **web:** use functional updater for session setQueryData ([09ab688](https://github.com/better-update/better-update/commit/09ab68854690adab4c8fce7d3ea42053618341bf)) - by @trancong12102

## [0.22.0](https://github.com/better-update/better-update/compare/@better-update/web@0.21.0...@better-update/web@0.22.0) (2026-05-28)

### ⚠ BREAKING CHANGES

* **env-vars:** migration 0049 recreates env_vars without a plaintext value
column; existing env var data is dropped and must be re-set via the CLI.

### Features

* **env-vars:** end-to-end encrypt + version environment variables ([#9](https://github.com/better-update/better-update/issues/9)) ([7062a44](https://github.com/better-update/better-update/commit/7062a4448d8640bdcc41de7d2dcf86cb8259662a)) - by @trancong12102

### Bug Fixes

* **web:** label the vault-access breadcrumb "Vault access" ([f43e1fa](https://github.com/better-update/better-update/commit/f43e1fafe5c730e0e8b58ac08c3ddc9673c98941)) - by @trancong12102

## [0.21.0](https://github.com/better-update/better-update/compare/@better-update/web@0.20.2...@better-update/web@0.21.0) (2026-05-27)

### Features

* **auth:** authenticate the CLI with Better Auth sessions ([61444d2](https://github.com/better-update/better-update/commit/61444d28ad50acf60d37877f7ccb10b38c33df0f)) - by @trancong12102

## [0.20.2](https://github.com/better-update/better-update/compare/@better-update/web@0.20.1...@better-update/web@0.20.2) (2026-05-21)

### Bug Fixes

* **web:** recover from transient router undefined throws on redirect ([bc3329a](https://github.com/better-update/better-update/commit/bc3329a96b9071094a08a0018d5106cd6574b20c)) - by @trancong12102

## [0.20.1](https://github.com/better-update/better-update/compare/@better-update/web@0.20.0...@better-update/web@0.20.1) (2026-05-21)

### Performance Improvements

* **web:** cut hero globe CPU ~2x ([#8](https://github.com/better-update/better-update/issues/8)) ([df77a32](https://github.com/better-update/better-update/commit/df77a3206e9f5309db1423e6cd5767e821fe0e01)) - by @trancong12102

## [0.20.0](https://github.com/better-update/better-update/compare/@better-update/web@0.19.0...@better-update/web@0.20.0) (2026-05-21)

### Features

* **web:** add Terms of Service and Privacy Policy pages ([9bc8e0a](https://github.com/better-update/better-update/commit/9bc8e0a79ebfe6c033ab87090317b079d8bf302a)) - by @trancong12102

## [0.19.0](https://github.com/better-update/better-update/compare/@better-update/web@0.18.0...@better-update/web@0.19.0) (2026-05-21)

### Features

* client-side E2E encrypted credential vault ([6e36671](https://github.com/better-update/better-update/commit/6e3667168e57a90a422b389f3e6337a13f8dddc4)) - by @trancong12102

## [0.18.0](https://github.com/better-update/better-update/compare/@better-update/web@0.17.0...@better-update/web@0.18.0) (2026-05-19)

### Features

* store submissions, iOS app metadata, credentials EAS-parity rework ([4198f66](https://github.com/better-update/better-update/commit/4198f66c7171ba065c2712e0d0007a6166d4983e)) - by @trancong12102

## [0.17.0](https://github.com/better-update/better-update/compare/@better-update/web@0.16.0...@better-update/web@0.17.0) (2026-05-19)

### Features

* **server:** seed production/staging/preview branches and channels on project create ([cb5bc4b](https://github.com/better-update/better-update/commit/cb5bc4b512dd0c7212a2c1df6893dc8c67e8c1f8)) - by @

## [0.16.0](https://github.com/better-update/better-update/compare/@better-update/web@0.15.0...@better-update/web@0.16.0) (2026-05-19)

### Features

* **builds:** mark dirty git working tree on build records ([e5d99cf](https://github.com/better-update/better-update/commit/e5d99cf2c5522ea1de04222849bc7e5c5d444ca5)) - by @trancong12102

## [0.15.0](https://github.com/better-update/better-update/compare/@better-update/web@0.14.0...@better-update/web@0.15.0) (2026-05-19)

### Features

* **web:** color-coded badges with icons for platform, distribution, channel, environment ([b60d49d](https://github.com/better-update/better-update/commit/b60d49d955b660199212da13beb67f57eb4af81d)) - by @trancong12102

## [0.14.0](https://github.com/better-update/better-update/compare/@better-update/web@0.13.0...@better-update/web@0.14.0) (2026-05-19)

### Features

* **web:** show build number, drop format and target columns in builds table ([ab813c8](https://github.com/better-update/better-update/commit/ab813c81ef0d194dff37dc637c07ff0b1597464e)) - by @trancong12102

## [0.13.0](https://github.com/better-update/better-update/compare/@better-update/web@0.12.1...@better-update/web@0.13.0) (2026-05-19)

### Features

* android multi credential sets resolvable by build profile ([7e71890](https://github.com/better-update/better-update/commit/7e718901a77df5bb180417a459870acb5751a212)) - by @trancong12102
* dashboard parity wave (fingerprints, env vars, build audience, update detail) ([d9930d7](https://github.com/better-update/better-update/commit/d9930d7575f435c120e153237dcee7f35b191d57)) - by @trancong12102
* per-update bundle size + downloads stats ([9ff1b14](https://github.com/better-update/better-update/commit/9ff1b1410104dcb0fe4fa5ddbf1b1c82ffae5959)) - by @trancong12102

## [0.12.1](https://github.com/better-update/better-update/compare/@better-update/web@0.12.0...@better-update/web@0.12.1) (2026-05-18)

**Note:** Version bump only for package @better-update/web

## [0.12.0](https://github.com/better-update/better-update/compare/@better-update/web@0.11.0...@better-update/web@0.12.0) (2026-05-18)

### ⚠ BREAKING CHANGES

* **env-vars:** drop encryption, render sensitive values with reveal + copy

### Features

* **env-vars:** drop encryption, render sensitive values with reveal + copy ([4176a46](https://github.com/better-update/better-update/commit/4176a46cb642a0ef611e12f0a28bd548de0fc8ef)) - by @trancong12102

### Bug Fixes

* **web:** allow picking any file in env-var upload dialog ([0ae42ff](https://github.com/better-update/better-update/commit/0ae42ffd62c7bb71689530712128e3ab0d708cd9)) - by @trancong12102

## [0.11.0](https://github.com/better-update/better-update/compare/@better-update/web@0.10.0...@better-update/web@0.11.0) (2026-05-18)

### Features

* **env-vars:** rewrite to EAS-style multi-env + org-scoped vars ([ddd0995](https://github.com/better-update/better-update/commit/ddd099505d513f73b3b93a339fa64b4be819737c)) - by @trancong12102

## [0.10.0](https://github.com/better-update/better-update/compare/@better-update/web@0.9.0...@better-update/web@0.10.0) (2026-05-15)

### Features

* **web:** per-route skeletons + top progress bar + onboarding Frame layout ([33616c7](https://github.com/better-update/better-update/commit/33616c7804c7ef55b55406729004dc28209a344f)) - by @trancong12102

## [0.9.0](https://github.com/better-update/better-update/compare/@better-update/web@0.8.1...@better-update/web@0.9.0) (2026-05-13)

### Features

* move build credential generation client-side and expand CLI surface ([d1ee3b2](https://github.com/better-update/better-update/commit/d1ee3b227708cf92585070749800ce905d21e7a0)) - by @trancong12102

## [0.8.1](https://github.com/better-update/better-update/compare/@better-update/web@0.8.0...@better-update/web@0.8.1) (2026-05-07)

### Bug Fixes

* **web:** defer API key list refetch until reveal dialog closes ([90dfb6a](https://github.com/better-update/better-update/commit/90dfb6ac827246b1aeb54ae6fc0658d5f1955b65)) - by @miiny1206
* **web:** lift create api key dialog and harden invalidation ([c0e5410](https://github.com/better-update/better-update/commit/c0e5410f3f1c827cf34b066cea5996ad155f6762)) - by @miiny1206

## [0.8.0](https://github.com/better-update/better-update/compare/@better-update/web@0.7.0...@better-update/web@0.8.0) (2026-05-07)

### Features

* send transactional invite emails via Cloudflare Email Service ([3b4e80c](https://github.com/better-update/better-update/commit/3b4e80c4e05d97a4f670db0ac29c95bc36ef6e85)) - by @trancong12102

### Bug Fixes

* **web:** align members table layout with frame footer count ([939081c](https://github.com/better-update/better-update/commit/939081c77cc5abe1b65aa4211b13f2191ea14fdd)) - by @trancong12102

## [0.7.0](https://github.com/better-update/better-update/compare/@better-update/web@0.6.1...@better-update/web@0.7.0) (2026-05-07)

### Features

* page-numbered pagination with sort across list endpoints ([ff90874](https://github.com/better-update/better-update/commit/ff90874474fb138e9aed36294de2029abce94d7a)) - by @trancong12102

## [0.6.1](https://github.com/better-update/better-update/compare/@better-update/web@0.6.0...@better-update/web@0.6.1) (2026-05-06)

### Bug Fixes

* **web:** harden route error handling and drop route loaders ([72808c1](https://github.com/better-update/better-update/commit/72808c17fbae3753e6f8252c626933af07d79f2f)) - by @trancong12102

## 0.6.0 (2026-05-06)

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

* **web:** detect mobile user agents first ([e53ef3e](https://github.com/better-update/better-update/commit/e53ef3e2c2607b1c098e34741a163b879b0bfe61)) - by @trancong12102
* **web:** lock avatar fallback text color against dropdown hover ([ba1310e](https://github.com/better-update/better-update/commit/ba1310e9d4d418f91da034864fd0fc64ad587904)) - by @trancong12102
* **web:** persist resolved theme state ([3b3122d](https://github.com/better-update/better-update/commit/3b3122dfcf36014fa0b6f97f9750e2a68b493949)) - by @trancong12102
* **web:** stabilize auth org flows ([d753911](https://github.com/better-update/better-update/commit/d753911b7ea3f1c74a4775b99636e8472a358246)) - by @trancong12102
* **web:** support http api proxy targets ([28cc22c](https://github.com/better-update/better-update/commit/28cc22c5a714e39b904ddb3a37c09e53af8df4f2)) - by @trancong12102

### Code Refactoring

* merge api + web onto single domain (better-update.dev) ([63acb2e](https://github.com/better-update/better-update/commit/63acb2ec54d3cfaafbfc68baebf9c0a770ced7c0)) - by @trancong12102
* **web:** merge accounts + dashboard into apps/web TanStack Start SSR ([98c4e10](https://github.com/better-update/better-update/commit/98c4e10b7040f60f0a909145fc320f2bf1355907)) - by @trancong12102

## [0.5.1](https://github.com/better-update/better-update/compare/@better-update/dashboard@0.5.0...@better-update/dashboard@0.5.1) (2026-04-22)

### Bug Fixes

* **ui,dashboard:** resolve nested-button bug in dialog/dropdown triggers ([8e02327](https://github.com/better-update/better-update/commit/8e023278593d508c2a1ba617220b3f67d4d46e1b)) - by @trancong12102

## [0.5.0](https://github.com/better-update/better-update/compare/@better-update/dashboard@0.4.0...@better-update/dashboard@0.5.0) (2026-04-22)

### Features

* **ui,apps:** tighten motion curves, press feedback, reduced-motion ([67dc84d](https://github.com/better-update/better-update/commit/67dc84df176212db51ad8692991b5435b2f2e2a7)) - by @trancong12102

## [0.4.0](https://github.com/better-update/better-update/compare/@better-update/dashboard@0.2.1...@better-update/dashboard@0.4.0) (2026-04-22)

### Features

* **apps:** add repository metadata to app manifests ([c9cd84b](https://github.com/better-update/better-update/commit/c9cd84b8dd8c0f57f262d92b76cc19aa4fcdf6d9)) - by @trancong12102
* **dashboard,accounts:** pending state + loader on async actions ([9ce8e6d](https://github.com/better-update/better-update/commit/9ce8e6d947bd42abdb116422950c776d6bae28c5)) - by @
* **dashboard:** dynamic page titles per route ([9ba917c](https://github.com/better-update/better-update/commit/9ba917cf79a0c3dd1e9f04d8d2be8afca97749eb)) - by @

## [0.3.0](https://github.com/better-update/better-update/compare/@better-update/dashboard@0.2.1...@better-update/dashboard@0.3.0) (2026-04-22)

### Features

* **dashboard,accounts:** pending state + loader on async actions ([9ce8e6d](https://github.com/better-update/better-update/commit/9ce8e6d947bd42abdb116422950c776d6bae28c5)) - by @trancong12102
* **dashboard:** dynamic page titles per route ([9ba917c](https://github.com/better-update/better-update/commit/9ba917cf79a0c3dd1e9f04d8d2be8afca97749eb)) - by @trancong12102

## [0.2.1](https://github.com/better-update/better-update/compare/@better-update/dashboard@0.2.0...@better-update/dashboard@0.2.1) (2026-04-22)

**Note:** Version bump only for package @better-update/dashboard

## [0.2.0](https://github.com/better-update/better-update/compare/@better-update/dashboard@0.1.0...@better-update/dashboard@0.2.0) (2026-04-22)

### Features

* **accounts:** github-only login redesign + dashboard→console split cleanup ([121f822](https://github.com/better-update/better-update/commit/121f822bcfd9e379d23d4d6b3e5c01849cf625d1)) - by @trancong12102
* **deploy:** auto-deploy wrangler apps on release tag ([4e1912c](https://github.com/better-update/better-update/commit/4e1912c0d59d52a5028d6ddd61e4407309584643)) - by @trancong12102

## 0.1.0 (2026-04-21)

### Features

* add audit log dashboard page and handler integration ([9227ed2](https://github.com/better-update/better-update/commit/9227ed2fc2fc02e10b0885a81c415098b343914a)) - by @trancong12102
* add branch rollout UI to channel card ([0416c62](https://github.com/better-update/better-update/commit/0416c6277a38d904f5912e0a869c8eccea5d0505)) - by @trancong12102
* add branch/channel delete UI, rollout target guard, and E2E tests ([9a3f26d](https://github.com/better-update/better-update/commit/9a3f26d7a3c775fd96e963f99d970eaace41dcc5)) - by @trancong12102
* add branches CRUD with project detail page and E2E tests ([624ceed](https://github.com/better-update/better-update/commit/624ceed9b000ea026ed50b2be00b5ccab47ad44c)) - by @trancong12102
* add build install link API endpoint and fix create org button ([513dbbb](https://github.com/better-update/better-update/commit/513dbbb7c8b31cfbd5199010da65ddaddacc958b)) - by @trancong12102
* add Builds tab to project detail dashboard ([e64f2ef](https://github.com/better-update/better-update/commit/e64f2ef6fd005bed9e654ddc9c65329c4890fa51)) - by @trancong12102
* add channels CRUD with project detail UI and E2E tests ([a953ed6](https://github.com/better-update/better-update/commit/a953ed66d59d7cdd23e5d9abf79ee02dbd0a124c)) - by @trancong12102
* add CLI update publish command ([5f4268a](https://github.com/better-update/better-update/commit/5f4268a90bacb8a231bbc98ca92bd70452bcf02c)) - by @trancong12102
* add credentials dashboard page with upload, activate, and delete ([762437b](https://github.com/better-update/better-update/commit/762437ba62813d905581cea1b4846820a10b04e0)) - by @trancong12102
* add dark mode theme system with server-persisted preference ([e482825](https://github.com/better-update/better-update/commit/e4828253a852bb63745726557f9acb65ddc1c5f0)) - by @trancong12102
* add dashboard auth pages, real project CRUD, and UI components ([0fc2e17](https://github.com/better-update/better-update/commit/0fc2e179a6f3f87945f9ffe2d055cf62caa4da61)) - by @trancong12102
* add deployment analytics with WAE tracking, query API, and dashboard charts ([1b3c730](https://github.com/better-update/better-update/commit/1b3c730cea3158d57b4b1d4a7ea5331a27466f55)) - by @trancong12102
* add environment variables (Phase 2) ([e88b91f](https://github.com/better-update/better-update/commit/e88b91f1569c5a0f8176213c9d09f1f104140eb6)) - by @trancong12102
* add install link dialog with QR code to build cards ([0de0198](https://github.com/better-update/better-update/commit/0de0198bfeea08787ce8a62359436632b4148980)) - by @trancong12102
* add navigation progress bar, Suspense skeleton, and server-side API keys fetch ([72c3850](https://github.com/better-update/better-update/commit/72c385076fff4e5ef321bd83623f2ac5157b9fcb)) - by @trancong12102
* add project deletion with cascade cleanup ([5f494d5](https://github.com/better-update/better-update/commit/5f494d5cff7309bcb18a8a5eb7a3c378ebb546d7)) - by @trancong12102
* add project rename endpoint, pagination UI, and E2E tests ([c49a45c](https://github.com/better-update/better-update/commit/c49a45c89794dc7aa982459ceaf3ac4acc9f8a0e)) - by @trancong12102
* add promote/republish update UI to dashboard ([2a9cc7b](https://github.com/better-update/better-update/commit/2a9cc7bbb41eb021b223f8fa7524c2163e41ab41)) - by @trancong12102
* add testing pyramid with vitest, fix Better Auth D1 config ([9948af7](https://github.com/better-update/better-update/commit/9948af7bff9d5b6a728585431a8582dd29ee34a5)) - by @trancong12102
* add UI package with shadcn and configure dashboard styling ([ea8f3d9](https://github.com/better-update/better-update/commit/ea8f3d9ddcd3fe11c7c5852ba2ae12238f9d051e)) - by @trancong12102
* add user account management page ([6216644](https://github.com/better-update/better-update/commit/6216644b8fb8cb82ce12ab3fa5cce04812e3edc9)) - by @trancong12102
* add Workers-compatible auth hashing, unified error format, and active org fix ([8781ed7](https://github.com/better-update/better-update/commit/8781ed719111c6cd88cf435729972bfa7ce6bc7e)) - by @trancong12102
* **cli,server,dashboard:** close EAS Update feature gaps ([#4](https://github.com/better-update/better-update/issues/4), [#6](https://github.com/better-update/better-update/issues/6), [#7](https://github.com/better-update/better-update/issues/7), [#2](https://github.com/better-update/better-update/issues/2)) ([ecdc224](https://github.com/better-update/better-update/commit/ecdc22423f4117ab27ddac15e175329bf50c1031)) - by @trancong12102
* complete analytics tab with channel health and update traffic charts ([86d4827](https://github.com/better-update/better-update/commit/86d4827e4d9c1364fc37e527d3bb5a1ec1049ea0)) - by @trancong12102
* enforce FP patterns with Effect-TS, XState v5, and eslint-plugin-functional ([79c60c0](https://github.com/better-update/better-update/commit/79c60c09e13cfafd027d122646af5d23a2dbdb11)) - by @trancong12102
* harden auth config and add management API E2E tests ([a081e02](https://github.com/better-update/better-update/commit/a081e02465f85734798b545d1ac5e415fbf08e29)) - by @trancong12102
* implement updates and assets CRUD with R2 uploads and dashboard UI ([70c7940](https://github.com/better-update/better-update/commit/70c7940eaf87878842f91069e21a8f7c69e844f4)) - by @trancong12102
* read Vite server port from process.env.PORT ([93cf7c8](https://github.com/better-update/better-update/commit/93cf7c8c657d8ed243dc614399b91254964be31f)) - by @trancong12102
* **repo:** add ota build compatibility matrix ([a715a02](https://github.com/better-update/better-update/commit/a715a02b3130e33ffc6263203e4d08ee5f2adc17)) - by @trancong12102
* **repo:** add rollback-to-embedded flows ([f5fe1c4](https://github.com/better-update/better-update/commit/f5fe1c439ad7424dc671d84a7b81721e9b6976ad)) - by @trancong12102
* **repo:** add update lifecycle and credential flows ([f55cf5d](https://github.com/better-update/better-update/commit/f55cf5dea7874540fef6c9620ab8ced7c78e872f)) - by @trancong12102
* **repo:** expand build management coverage and dashboard details ([96d8d11](https://github.com/better-update/better-update/commit/96d8d11c41a171d67a3dad82d936c924a3e614c7)) - by @trancong12102
* **repo:** switch uploads to direct r2 flow ([736e7f1](https://github.com/better-update/better-update/commit/736e7f17d887a773b35038119981b31195b4f510)) - by @trancong12102

### Bug Fixes

* address council review findings for account management ([f1bb562](https://github.com/better-update/better-update/commit/f1bb56255c6be71225dee601148902deee04e048)) - by @trancong12102
* address council review findings for analytics tab ([4fc1c86](https://github.com/better-update/better-update/commit/4fc1c8611416572ccba529e6b569fbe14ccf4d06)) - by @trancong12102
* address council review findings for audit log ([badcd92](https://github.com/better-update/better-update/commit/badcd92998385bf803d1be12279f6b61a307c20e)) - by @trancong12102
* address council review findings for deployment analytics ([288f18f](https://github.com/better-update/better-update/commit/288f18fef4ebbf0e0d294a5a63be2af58760882b)) - by @trancong12102
* address council review findings for environment variables ([d1c91dd](https://github.com/better-update/better-update/commit/d1c91ddf338231ff13ee05cb0b9cdce58ab33352)) - by @trancong12102
* address council review findings for install link and org dialog ([1f637ac](https://github.com/better-update/better-update/commit/1f637ac9bf137665e4214b83393256a65dedadff)) - by @trancong12102
* address P1-P2 council review findings for credential vault ([dcbc47d](https://github.com/better-update/better-update/commit/dcbc47d5e422cd3d6fb625e004d766f83ed8eff1)) - by @trancong12102
* address P2-P3 council review findings for builds UI ([bb03152](https://github.com/better-update/better-update/commit/bb031520fcb291561c2955ed96ff873470b9fd33)) - by @trancong12102
* address remaining P2-P3 council review findings ([4d39840](https://github.com/better-update/better-update/commit/4d39840d7aee7fbddd270c8e854be88774b534dc)) - by @trancong12102
* address remaining P3 council review findings ([3ab79d5](https://github.com/better-update/better-update/commit/3ab79d5c09584758e2669597f5a0f4fa96d0dea2)) - by @trancong12102
* **dashboard:** remove build upload UI and restrict uploads to CLI only ([278b011](https://github.com/better-update/better-update/commit/278b0117945a6b766171df0a74d1443b0710ab10)) - by @trancong12102
* rename setTheme to updateTheme to satisfy react/hook-use-state ([796b599](https://github.com/better-update/better-update/commit/796b59950a19dee063e56a3fb5e4f6df97311700)) - by @trancong12102
* **repo:** add knip dead code detection, fix timing-safe HMAC verification ([ef3e3b6](https://github.com/better-update/better-update/commit/ef3e3b6c6d936e85346ed2b0f53941e92cc8d226)) - by @trancong12102
* **repo:** harden update publish and republish flows ([5b2a7b7](https://github.com/better-update/better-update/commit/5b2a7b7dc164baf29bbe54db83174f3a1f09b503)) - by @trancong12102
* **server:** harden auth, deduplicate code, and fix council review findings ([f268f01](https://github.com/better-update/better-update/commit/f268f01574ee31e1f7094f1cf37fb0b660067ca0)) - by @trancong12102
* **server:** implement expo-current-update-id 204 short-circuit and reduce response copies ([021c6a7](https://github.com/better-update/better-update/commit/021c6a7a5258da87baefcf9947159eea386d9849)) - by @trancong12102

### Performance Improvements

* **dashboard:** share single server across all E2E tests via globalSetup ([b6d4448](https://github.com/better-update/better-update/commit/b6d44484d3d7b29560b28172e1a2f71b3b89cea4)) - by @trancong12102
