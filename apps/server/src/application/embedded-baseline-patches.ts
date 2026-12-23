import { Effect } from "effect";

import { UpdateRepo } from "../repositories";
import { BundleRepo } from "../repositories/bundle";
import { projectPatchPrefix, purgePrefix } from "./purge-project-storage";

interface EmbeddedBaseline {
  readonly projectId: string;
  readonly runtimeVersion: string;
  readonly platform: string;
  readonly id: string;
}

/**
 * Delete the patches made from a baseline whose bundle is no longer the one
 * registered. Devices that ask for one get the full bundle until the next
 * publish makes new ones. Best effort: a failure is logged.
 */
export const purgeBaselinePatches = (baseline: EmbeddedBaseline) => {
  const { projectId, runtimeVersion, platform, id } = baseline;
  // The part of `patchR2Key` every patch from this baseline shares.
  const prefix = `${projectPatchPrefix(projectId)}${runtimeVersion}/${platform}/${id.toLowerCase()}__`;
  return BundleRepo.use((repo) => purgePrefix(repo, prefix)).pipe(
    Effect.catchCause((cause) =>
      Effect.logError("Could not delete the patches of an embedded baseline", { prefix }, cause),
    ),
  );
};

/**
 * Run `register`, which may register a baseline again under its id, and drop the
 * patches made from the earlier bundle when `launchHash` is another one. A patch
 * key names the id only, so a device would apply them to the wrong bundle.
 */
export const replacingBaseline = <Result extends { readonly ok: boolean }, Failure, Requirements>(
  params: { readonly baseline: EmbeddedBaseline; readonly launchHash: string | undefined },
  register: Effect.Effect<Result, Failure, Requirements>,
) =>
  Effect.gen(function* () {
    const { baseline, launchHash } = params;
    const replacedHash = yield* UpdateRepo.use((repo) =>
      repo.findLaunchAssetHashByUpdateId({ updateId: baseline.id }),
    );
    const result = yield* register;
    if (result.ok && replacedHash !== null && replacedHash !== launchHash) {
      yield* purgeBaselinePatches(baseline);
    }
    return result;
  });
