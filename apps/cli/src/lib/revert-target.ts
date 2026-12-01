import type { Platform } from "./build-profile";

/** The update fields `update revert --branch` needs to pick a revert target. */
export interface RevertCandidate {
  readonly groupId: string;
  readonly platform: Platform;
  readonly runtimeVersion: string;
}

/**
 * The runtime version(s) whose latest update is being reverted, per platform.
 * The `nativeVersion` policy resolves a different value per platform, so this
 * is a map rather than one string; `--runtime-version` fills every platform.
 */
export type PlatformRuntimeVersions = Readonly<Partial<Record<Platform, string>>>;

export type RevertTarget<Candidate extends RevertCandidate> =
  /** Republish `previous`; `latest` is the group being undone. */
  | { readonly _tag: "Found"; readonly latest: Candidate; readonly previous: Candidate }
  /** Fewer than two groups on the runtime: nothing to republish. */
  | { readonly _tag: "NoPrevious" }
  /** No runtime was resolved and the branch carries several: refuse to guess. */
  | { readonly _tag: "AmbiguousRuntime"; readonly runtimeVersions: readonly string[] };

const distinct = (values: readonly string[]): readonly string[] => [...new Set(values)];

/** The first update of each group, in list order (newest group first). */
const firstOfEachGroup = <Candidate extends RevertCandidate>(
  updates: readonly Candidate[],
): readonly Candidate[] => {
  const seen = new Set<string>();
  return updates.filter((update) => {
    if (seen.has(update.groupId)) {
      return false;
    }
    seen.add(update.groupId);
    return true;
  });
};

/**
 * Pick the group `update revert --branch` republishes: the group before the
 * latest one ON THE SAME RUNTIME. Two runtimes sharing a branch (an app's 5.1.8
 * and 5.1.9 builds) interleave their groups, so "the second-newest group on the
 * branch" can belong to the other runtime, and republishing it would hand one
 * runtime's devices nothing and the other an unexpected update.
 *
 * `updates` must be the branch's updates newest first, already narrowed to the
 * requested platform(s). With `runtimeVersions` undefined (it could not be
 * resolved) the pick is only safe when the branch carries a single runtime.
 */
export const selectRevertTarget = <Candidate extends RevertCandidate>(
  updates: readonly Candidate[],
  runtimeVersions: PlatformRuntimeVersions | undefined,
): RevertTarget<Candidate> => {
  if (runtimeVersions === undefined) {
    const present = distinct(updates.map((update) => update.runtimeVersion));
    if (present.length > 1) {
      return { _tag: "AmbiguousRuntime", runtimeVersions: present };
    }
  }
  const onRuntime =
    runtimeVersions === undefined
      ? updates
      : updates.filter((update) => runtimeVersions[update.platform] === update.runtimeVersion);
  const [latest, previous] = firstOfEachGroup(onRuntime);
  return latest === undefined || previous === undefined
    ? { _tag: "NoPrevious" }
    : { _tag: "Found", latest, previous };
};

/** "5.1.9" or "ios 5.1.9(12), android 5.1.9(34)" for messages. */
export const describeRevertRuntime = (runtimeVersions: PlatformRuntimeVersions): string => {
  const entries = (["ios", "android"] as const).flatMap((platform) => {
    const value = runtimeVersions[platform];
    return value === undefined ? [] : [[platform, value] as const];
  });
  const values = distinct(entries.map(([, value]) => value));
  return values.length === 1
    ? values.join("")
    : entries.map(([platform, value]) => `${platform} ${value}`).join(", ");
};
