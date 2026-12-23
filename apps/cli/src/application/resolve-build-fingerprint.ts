import { Effect } from "effect";

import { wantsOtaExpoConfig } from "../lib/ota-expo-config";

import type { FingerprintRun } from "../lib/fingerprint";

/**
 * Per-platform fingerprint (matching EAS) so the recorded build hash lines up
 * with the per-platform `fingerprint`-policy runtime version and with updates
 * fingerprinted the same way. Best-effort: a failure records no hash.
 *
 * `fingerprint` is the same memoized run the runtime version resolved from, so
 * a `fingerprint`-policy build hashes the tree once and records exactly the
 * hash it stamped as its runtime version.
 *
 * Gated on the project doing OTA at all, NOT on it being Expo-managed: a bare
 * tree shipping expo-updates can use the `fingerprint` policy too, and
 * recording its runtime version without the hash to correlate against leaves
 * `builds compatibility-matrix` unable to answer for exactly the builds this
 * gate exists to cover. Matches the gate in `upload-workflow`, so `build` and
 * `upload` record the same fields.
 */
export const resolveFingerprintHash = (params: {
  readonly isExpo: boolean;
  readonly userCwd: string;
  readonly fingerprint: FingerprintRun;
}) =>
  Effect.gen(function* () {
    const doesOta = params.isExpo || (yield* wantsOtaExpoConfig(params.userCwd));
    return doesOta
      ? yield* params.fingerprint.pipe(
          Effect.map((entry) => entry.hash),
          Effect.orElseSucceed(() => undefined),
        )
      : undefined;
  });
