import { Effect } from "effect";

import { isAuthError } from "../lib/auth-errors";
import { PartialCompletionError } from "../lib/exit-codes";
import { formatCause } from "../lib/format-error";

/** What a build that could not be uploaded leaves behind for the user. */
export interface FinishedNativeBuild {
  readonly platform: string;
  readonly profileName: string;
  /** Copies `--output` made; everything else goes with the build directory. */
  readonly exported: readonly (string | undefined)[];
  /** Whether `builds upload` takes such a copy. */
  readonly uploadable: boolean;
}

/** The `builds upload` command for files that outlive the build. */
export const uploadCommandLine = (
  build: Pick<FinishedNativeBuild, "platform" | "profileName">,
  files: readonly string[],
): string =>
  `better-update builds upload --platform ${build.platform} --profile ${build.profileName} ${files.map((file) => `"${file}"`).join(" ")}`;

const nextStep = (build: FinishedNativeBuild, exported: readonly string[]): string => {
  if (exported.length === 0) {
    return `The app was built but not uploaded, and its files are removed with the build directory. Sign in, then build again with --platform ${build.platform}.`;
  }
  return build.uploadable
    ? `The app was built but not uploaded. Sign in, then upload it with: ${uploadCommandLine(build, exported)}`
    : `The app was built and copied to ${exported.map((file) => `"${file}"`).join(" ")}, but not uploaded. Sign in, then build again with --platform ${build.platform} to upload it.`;
};

/**
 * For the steps after the native build: a refused login fails them as partial
 * work, because `runCommand` answers a bare one by logging in and running the
 * whole command again, which would increment the version and build a second
 * time. Every other failure passes through.
 */
export const withoutRebuildAfterLogin =
  (build: FinishedNativeBuild) =>
  <Value, Err, Services>(
    effect: Effect.Effect<Value, Err, Services>,
  ): Effect.Effect<Value, Err | PartialCompletionError, Services> =>
    effect.pipe(
      Effect.mapError((error) => {
        if (!isAuthError(error)) {
          return error;
        }
        const exported = build.exported.filter((file) => file !== undefined);
        const detail = nextStep(build, exported);
        return new PartialCompletionError({
          message: `${formatCause(error)}\n${detail}`,
          failure: error,
          data: { platform: build.platform, uploaded: false, exported },
          detail,
        });
      }),
    );
