import type { Platform } from "./build-profile";

/** The update fields `update revert` needs to plan a revert. */
export interface RevertCandidate {
  readonly id: string;
  readonly groupId: string;
  readonly platform: Platform;
  readonly runtimeVersion: string;
}

/**
 * A runtime version per platform. The `nativeVersion` policy resolves a
 * different value per platform (`5.1.9(12)` vs `5.1.9(34)`), so runtime
 * versions are always handled per platform, never as one string.
 */
export type PlatformRuntimeVersions = Readonly<Partial<Record<Platform, string>>>;

/** Undo `latest` on its (platform, runtime) track by republishing `previous`. */
export interface RevertStep<Candidate extends RevertCandidate> {
  readonly latest: Candidate;
  readonly previous: Candidate;
}

export type RevertPlan<Candidate extends RevertCandidate> =
  /** No update in scope. */
  | { readonly _tag: "NothingToRevert" }
  /** `item` is not the newest update on its (platform, runtime) track. */
  | { readonly _tag: "NotLatest"; readonly item: Candidate; readonly latest: Candidate }
  /** Every platform has an earlier update on its own runtime. */
  | { readonly _tag: "Republish"; readonly steps: readonly RevertStep<Candidate>[] }
  /** No platform has an earlier update on its runtime. */
  | { readonly _tag: "NoPrevious"; readonly items: readonly Candidate[] }
  /** Some platforms have an earlier update, others do not. */
  | {
      readonly _tag: "Mixed";
      readonly withPrevious: readonly Platform[];
      readonly withoutPrevious: readonly Platform[];
    };

const distinct = <Value>(values: readonly Value[]): readonly Value[] => [...new Set(values)];

/**
 * The items of the group a branch revert undoes, newest first `updates` in.
 * Without `runtimeVersion`: every item of the newest group (each platform keeps
 * its own runtime). With it: the newest group that has an update on that
 * runtime, and only its items ON that runtime — under `nativeVersion` the other
 * platform's item carries another runtime and is left alone.
 */
export const latestGroupItems = <Candidate extends RevertCandidate>(
  updates: readonly Candidate[],
  runtimeVersion: string | undefined,
): readonly Candidate[] => {
  const onRuntime = (update: Candidate) =>
    runtimeVersion === undefined || update.runtimeVersion === runtimeVersion;
  const anchor = updates.find(onRuntime);
  return anchor === undefined
    ? []
    : updates.filter((update) => update.groupId === anchor.groupId && onRuntime(update));
};

/**
 * Plan the revert of `items` (one group's updates) per platform: each item must
 * be the newest update on its own (platform, runtime) track, and is undone by
 * republishing the update before it on that same track. Runtimes are never
 * mixed across platforms or groups. `updates` is the branch's updates, newest
 * first.
 */
export const planRevert = <Candidate extends RevertCandidate>(
  updates: readonly Candidate[],
  items: readonly Candidate[],
): RevertPlan<Candidate> => {
  if (items.length === 0) {
    return { _tag: "NothingToRevert" };
  }
  const tracks = items.map((item) => {
    const track = updates.filter(
      (update) =>
        update.platform === item.platform && update.runtimeVersion === item.runtimeVersion,
    );
    return {
      item,
      latest: track[0] ?? item,
      previous: track.find((update) => update.groupId !== item.groupId),
    };
  });
  const stale = tracks.find((track) => track.latest.groupId !== track.item.groupId);
  if (stale !== undefined) {
    return { _tag: "NotLatest", item: stale.item, latest: stale.latest };
  }
  const steps = tracks.flatMap(({ item, previous }) =>
    previous === undefined ? [] : [{ latest: item, previous }],
  );
  if (steps.length === tracks.length) {
    return { _tag: "Republish", steps };
  }
  if (steps.length === 0) {
    return { _tag: "NoPrevious", items };
  }
  return {
    _tag: "Mixed",
    withPrevious: steps.map((step) => step.latest.platform),
    withoutPrevious: tracks
      .filter((track) => track.previous === undefined)
      .map((track) => track.item.platform),
  };
};

/**
 * What to hand the republish endpoint. The whole previous group
 * (`sourceGroupId`, one new group) only when the planned updates are EXACTLY
 * that group's members on the branch; otherwise each planned update by its own
 * id (`sourceUpdateId`, one new group each), so a platform outside the plan —
 * or on another runtime — is never republished along with it.
 */
export const republishSources = <Candidate extends RevertCandidate>(
  updates: readonly Candidate[],
  steps: readonly RevertStep<Candidate>[],
):
  | { readonly _tag: "Group"; readonly groupId: string }
  | { readonly _tag: "Updates"; readonly updates: readonly Candidate[] } => {
  const planned = steps.map((step) => step.previous);
  const [groupId, ...others] = distinct(planned.map((update) => update.groupId));
  const members = updates.filter((update) => update.groupId === groupId);
  const exact =
    groupId !== undefined &&
    others.length === 0 &&
    members.length === planned.length &&
    members.every((member) => planned.some((update) => update.id === member.id));
  return exact ? { _tag: "Group", groupId } : { _tag: "Updates", updates: planned };
};

/** Platform → runtime of `items`. */
export const runtimeVersionsOf = (items: readonly RevertCandidate[]): PlatformRuntimeVersions =>
  Object.fromEntries(items.map((item) => [item.platform, item.runtimeVersion] as const));

/** Whether any platform of `items` has updates on more than one runtime on the branch. */
export const branchHasSeveralRuntimes = (
  updates: readonly RevertCandidate[],
  items: readonly RevertCandidate[],
): boolean =>
  items.some(
    (item) =>
      distinct(
        updates
          .filter((update) => update.platform === item.platform)
          .map((update) => update.runtimeVersion),
      ).length > 1,
  );

/**
 * Compare the newest group's runtimes with the app config's. `Unknown` when the
 * config names none of the group's platforms.
 */
export const compareWithConfig = (
  items: readonly RevertCandidate[],
  config: PlatformRuntimeVersions | undefined,
): "Agree" | "Differ" | "Unknown" => {
  const compared = items.filter((item) => config?.[item.platform] !== undefined);
  if (compared.length === 0) {
    return "Unknown";
  }
  return compared.every((item) => config?.[item.platform] === item.runtimeVersion)
    ? "Agree"
    : "Differ";
};

/** "5.1.9" or "ios 5.1.9(12), android 5.1.9(34)" for messages. */
export const describeRuntimeVersions = (runtimeVersions: PlatformRuntimeVersions): string => {
  const entries = (["ios", "android"] as const).flatMap((platform) => {
    const value = runtimeVersions[platform];
    return value === undefined ? [] : [[platform, value] as const];
  });
  const values = distinct(entries.map(([, value]) => value));
  return values.length === 1
    ? values.join("")
    : entries.map(([platform, value]) => `${platform} ${value}`).join(", ");
};
