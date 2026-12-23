import type { Platform } from "./build-profile";

/** The update fields `update revert` needs to plan a revert. */
export interface RevertCandidate {
  readonly id: string;
  readonly groupId: string;
  readonly platform: Platform;
  readonly runtimeVersion: string;
  /** A rollback-to-embedded directive (never republishable). */
  readonly isRollback: boolean;
  readonly rolloutPercentage: number;
  readonly signature: string | null;
  readonly certificateChain: string | null;
  readonly manifestBody: string | null;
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
  /** Every platform has an earlier, fully released update on its own runtime. */
  | { readonly _tag: "Republish"; readonly steps: readonly RevertStep<Candidate>[] }
  /** No platform has one. */
  | { readonly _tag: "NoPrevious"; readonly items: readonly Candidate[] }
  /** Some platforms have one, others do not. */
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
 *
 * Only a fully released update is a target: that is all the server falls back
 * to below the newest one, while a republish goes to every device. So a pulled
 * rollout (0%) is never put back, and one left part way is never completed.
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
      previous: track.find(
        (update) => update.groupId !== item.groupId && update.rolloutPercentage === 100,
      ),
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

/** One server call of a revert, in execution order. */
export type RevertAction<Candidate extends RevertCandidate> =
  | { readonly _tag: "RepublishGroup"; readonly groupId: string }
  | { readonly _tag: "RepublishUpdate"; readonly update: Candidate }
  /**
   * The update before the latest one is a rollback directive, which the
   * server will not republish; restoring that state means publishing a new
   * rollback-to-embedded directive for those platforms and runtimes.
   */
  | { readonly _tag: "RollBackToEmbedded"; readonly targets: PlatformRuntimeVersions };

/**
 * Turn the planned steps into server calls: republish the previous updates
 * (as their group when it matches exactly, else one by one), and replace every
 * previous rollback directive with a fresh rollback-to-embedded directive.
 */
export const revertActions = <Candidate extends RevertCandidate>(
  updates: readonly Candidate[],
  steps: readonly RevertStep<Candidate>[],
): readonly RevertAction<Candidate>[] => {
  const republish = steps.filter((step) => !step.previous.isRollback);
  const directives = steps.filter((step) => step.previous.isRollback);
  const toActions = (
    source: ReturnType<typeof republishSources<Candidate>>,
  ): readonly RevertAction<Candidate>[] =>
    source._tag === "Group"
      ? [{ _tag: "RepublishGroup", groupId: source.groupId }]
      : source.updates.map((update) => ({ _tag: "RepublishUpdate", update }));
  const republishActions =
    republish.length === 0 ? [] : toActions(republishSources(updates, republish));
  return directives.length === 0
    ? republishActions
    : [
        ...republishActions,
        {
          _tag: "RollBackToEmbedded",
          targets: runtimeVersionsOf(directives.map((step) => step.latest)),
        },
      ];
};

/**
 * The updates being reverted that are mid-rollout (0 < % < 100). The server
 * refuses to publish onto such a (platform, runtime) track, so a multi-call
 * revert could put one platform live and then stop on the other — and a
 * re-run would then revert the update it just republished. Refuse before the
 * first call. A 0% update (a reverted rollout) does not block publishing.
 */
export const midRollout = <Candidate extends RevertCandidate>(
  latest: readonly Candidate[],
): readonly Candidate[] =>
  latest.filter((update) => update.rolloutPercentage > 0 && update.rolloutPercentage < 100);

/**
 * Steps `revert` cannot carry out without a signing key: a previous update
 * that is code-signed or carries a precomputed manifest (the server requires a
 * replacement signed manifest to republish it), or a previous rollback
 * directive that was signed (an unsigned replacement would be rejected by
 * devices that enforce code signing).
 */
export const signedSteps = <Candidate extends RevertCandidate>(
  steps: readonly RevertStep<Candidate>[],
): readonly RevertStep<Candidate>[] =>
  steps.filter(({ previous }) =>
    previous.isRollback
      ? previous.signature !== null
      : previous.signature !== null ||
        previous.certificateChain !== null ||
        previous.manifestBody !== null,
  );

/**
 * Why one `--runtime-version` cannot be applied to every platform of a
 * rollback, or `undefined` when it can: the platforms must resolve to one and
 * the same runtime (not so under `nativeVersion`), and that must be known.
 */
export const runtimeOverrideConflict = (
  resolved: readonly { readonly platform: Platform; readonly runtimeVersion: string | undefined }[],
): string | undefined => {
  if (resolved.length < 2) {
    return undefined;
  }
  const platforms = resolved.map((entry) => entry.platform).join(" and ");
  const known = resolved.flatMap((entry) =>
    entry.runtimeVersion === undefined ? [] : [[entry.platform, entry.runtimeVersion] as const],
  );
  if (known.length < resolved.length) {
    return `--runtime-version names one runtime version, but this project's app config could not confirm that ${platforms} share one. Pass --platform to roll back a single platform.`;
  }
  return distinct(known.map(([, value]) => value)).length === 1
    ? undefined
    : `--runtime-version names one runtime version, but ${platforms} resolve different ones (${describeRuntimeVersions(Object.fromEntries(known))}). Pass --platform to roll back a single platform.`;
};
