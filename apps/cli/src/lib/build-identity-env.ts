/**
 * Build-identity env for subprocesses (app config evaluation, install, hooks,
 * prebuild, native build).
 *
 * The CLI's own names are `BETTER_UPDATE_BUILD*`. Each one that `eas build
 * --local` also sets is mirrored under its `EAS_BUILD*` name, because app
 * configs written for EAS gate on those: an `app.config.ts` that validates its
 * env strictly only when `EAS_BUILD` is set would otherwise skip validation
 * here without a word and ship a stub config.
 *
 * Two identity vars are NOT mirrored:
 *   - `RUNNER`: EAS uses `eas-build` / `local-build-plugin` to say where a build
 *     ran, and code that branches on it would be told something untrue.
 *   - `PROJECT_ID`: `EAS_BUILD_PROJECT_ID` is the Expo project id. This build's
 *     id is a Better Update project id, and code that reads the EAS var expects
 *     the other kind.
 */
const EAS_MIRRORED_SUFFIXES = [
  "",
  "_PLATFORM",
  "_PROFILE",
  "_GIT_COMMIT_HASH",
  "_WORKINGDIR",
  "_IOS_APP_VERSION",
  "_IOS_BUILD_NUMBER",
  "_ANDROID_VERSION_NAME",
  "_ANDROID_VERSION_CODE",
] as const;

/** The `EAS_BUILD*` counterpart of every mirrored `BETTER_UPDATE_BUILD*` key in `identity`. */
export const easBuildAliases = (
  identity: Readonly<Record<string, string>>,
): Record<string, string> =>
  Object.fromEntries(
    EAS_MIRRORED_SUFFIXES.flatMap((suffix) => {
      const value = identity[`BETTER_UPDATE_BUILD${suffix}`];
      return value === undefined ? [] : [[`EAS_BUILD${suffix}`, value]];
    }),
  );

/**
 * Layer build-identity vars over `base`. The `BETTER_UPDATE_BUILD*` values
 * always win. The `EAS_BUILD*` mirrors sit UNDER `base`, so a value the user
 * set themselves (profile `env`, a remote env var) is kept. That is also the
 * way to opt out, e.g. `"EAS_BUILD": ""` in the profile's `env`.
 */
export const withBuildIdentity = (
  base: Readonly<Record<string, string>>,
  identity: Readonly<Record<string, string>>,
): Record<string, string> => ({
  ...easBuildAliases(identity),
  ...base,
  ...identity,
});
