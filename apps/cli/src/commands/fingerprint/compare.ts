import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import type { BuildPlatform } from "@better-update/api";

import { wrapUnlessAuthError } from "../../lib/auth-errors";
import { FingerprintMismatchError } from "../../lib/exit-codes";
import {
  FingerprintError,
  runFingerprintForPlatform,
  runFingerprintFull,
} from "../../lib/fingerprint";
import { printHuman } from "../../lib/output";
import { optionalArgument, optionalFlag } from "../../lib/params";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";
import { CliRuntime } from "../../services/cli-runtime";
import { envSelectionFlags, pullFingerprintEnv } from "./selected-env";

import type { Platform } from "../../lib/build-profile";
import type { AuthRequiredError } from "../../lib/exit-codes";
import type { ApiClient, ApiClientService } from "../../services/api-client";
import type { EnvSelection } from "./selected-env";

interface ResolvedSides {
  readonly side1: FingerprintRef;
  readonly side2: FingerprintRef;
}

/** A resolved side of the comparison. */
interface FingerprintRef {
  readonly label: string;
  readonly hash: string;
}

/** A side recorded on the server, and the platform its hash covers. */
interface RecordedRef extends FingerprintRef {
  readonly platform: BuildPlatform;
}

/**
 * Normalize a `--build-id` / `--update-id` arg into a string array. The flag is
 * repeatable (`--build-id a --build-id b`) and every occurrence may itself be
 * comma-separated (`--build-id a,b`, the `--events` idiom on `webhooks create`);
 * both forms flatten to the same list.
 */
const toStringArray = (values: readonly string[]): readonly string[] =>
  values
    .flatMap((entry) => entry.split(","))
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

const fetchBuildRef = (
  api: ApiClient,
  id: string,
): Effect.Effect<RecordedRef, AuthRequiredError | FingerprintError> =>
  Effect.gen(function* () {
    const build = yield* api.builds
      .get({ params: { id } })
      .pipe(
        Effect.mapError(
          wrapUnlessAuthError(
            (cause) =>
              new FingerprintError({ message: `Failed to fetch build ${id}: ${String(cause)}` }),
          ),
        ),
      );
    if (build.fingerprintHash === null) {
      return yield* new FingerprintError({
        message: `Build ${id} has no recorded fingerprint hash (it was published before fingerprint capture).`,
      });
    }
    return { label: `build ${id}`, hash: build.fingerprintHash, platform: build.platform };
  });

const fetchUpdateRef = (
  api: ApiClient,
  id: string,
): Effect.Effect<RecordedRef, AuthRequiredError | FingerprintError> =>
  Effect.gen(function* () {
    const update = yield* api.updates
      .get({ params: { id } })
      .pipe(
        Effect.mapError(
          wrapUnlessAuthError(
            (cause) =>
              new FingerprintError({ message: `Failed to fetch update ${id}: ${String(cause)}` }),
          ),
        ),
      );
    if (update.fingerprintHash === null) {
      return yield* new FingerprintError({
        message: `Update ${id} has no recorded fingerprint hash (it was published before fingerprint capture).`,
      });
    }
    return { label: `update ${id}`, hash: update.fingerprintHash, platform: update.platform };
  });

interface LocalProject {
  readonly projectRoot: string;
  readonly env: EnvSelection;
}

const localRef = ({ projectRoot, env }: LocalProject, platform: Platform | undefined) =>
  Effect.gen(function* () {
    const envVars = yield* pullFingerprintEnv(projectRoot, env);
    const { hash } =
      platform === undefined
        ? yield* runFingerprintFull({ projectRoot, envVars })
        : yield* runFingerprintForPlatform({ projectRoot, platform, envVars });
    return {
      label: platform === undefined ? "local project" : `local project (${platform})`,
      hash,
    } satisfies FingerprintRef;
  });

/**
 * The platform to hash the local project for, so that it compares with `ref`:
 * the CLI records one platform's hash, never the combined one.
 */
const recordedPlatform = (
  ref: RecordedRef,
  requested: Platform | undefined,
): Effect.Effect<Platform, FingerprintError> => {
  const { platform } = ref;
  if (platform !== "ios" && platform !== "android") {
    return Effect.fail(
      new FingerprintError({
        message: `The ${ref.label} is a ${platform} build; a local fingerprint covers ios or android.`,
      }),
    );
  }
  return requested === undefined || requested === platform
    ? Effect.succeed(platform)
    : Effect.fail(
        new FingerprintError({
          message: `--platform ${requested} does not match the ${ref.label}, which is for ${platform}.`,
        }),
      );
};

export const compareCommand = Command.make(
  "compare",
  {
    hash: Argument.String("hash").pipe(
      Argument.withDescription("Fingerprint hash to compare against the local project"),
      optionalArgument,
    ),
    "build-id": Flag.String("build-id").pipe(
      Flag.withDescription(
        "Build id to resolve a fingerprint from (repeatable or comma-separated, max 2)",
      ),
      Flag.atLeast(0),
    ),
    "update-id": Flag.String("update-id").pipe(
      Flag.withDescription(
        "Update id to resolve a fingerprint from (repeatable or comma-separated, max 2)",
      ),
      Flag.atLeast(0),
    ),
    platform: Flag.Literals("platform", ["ios", "android"]).pipe(
      Flag.withDescription(
        "Compute the local fingerprint for a single platform (with --build-id/--update-id it is taken from that record)",
      ),
      optionalFlag,
    ),
    ...envSelectionFlags,
  },
  (args) => runCompare(args).pipe(runCommand({ json: "value" })),
).pipe(
  Command.withDescription(
    "Compare two fingerprint hashes by build id, update id, or against the local project",
  ),
);

interface CompareArgs extends EnvSelection {
  readonly hash: string | undefined;
  readonly "build-id": readonly string[];
  readonly "update-id": readonly string[];
  readonly platform: Platform | undefined;
}

export const runCompare = (args: CompareArgs) =>
  Effect.gen(function* () {
    const buildIds = toStringArray(args["build-id"]);
    const updateIds = toStringArray(args["update-id"]);

    if (buildIds.length + updateIds.length > 2) {
      return yield* new FingerprintError({
        message: "Compare at most two fingerprints (combined --build-id and --update-id).",
      });
    }

    const runtime = yield* CliRuntime;
    const projectRoot = yield* runtime.cwd;
    const idRefs = yield* buildIdRefs(buildIds, updateIds);

    const { side1, side2 } = yield* resolveSides({
      idRefs,
      positionalHash: args.hash?.trim(),
      local: { projectRoot, env: args },
      platform: args.platform,
    });

    const hashedWithShellEnv =
      idRefs.length < 2 && args.environment === undefined && args.profile === undefined;
    return yield* compareSides(side1, side2, hashedWithShellEnv);
  });

/**
 * Build the resolution effects for the requested ids. The server is only
 * contacted (via `apiClient`) when at least one id is supplied, so the
 * hash-vs-local and nothing-to-compare paths never require auth.
 */
const buildIdRefs = (
  buildIds: readonly string[],
  updateIds: readonly string[],
): Effect.Effect<
  readonly Effect.Effect<RecordedRef, AuthRequiredError | FingerprintError>[],
  AuthRequiredError,
  ApiClientService
> =>
  Effect.gen(function* () {
    if (buildIds.length + updateIds.length === 0) {
      return [];
    }
    const api = yield* apiClient;
    return [
      ...buildIds.map((id) => fetchBuildRef(api, id)),
      ...updateIds.map((id) => fetchUpdateRef(api, id)),
    ];
  });

/** Print the verdict and return the JSON payload; differing hashes fail (exit 1). */
const compareSides = (side1: FingerprintRef, side2: FingerprintRef, hashedWithShellEnv: boolean) =>
  Effect.gen(function* () {
    if (side1.hash === side2.hash) {
      yield* printHuman(`Fingerprints match: ${side1.hash}`);
      return { side1: toPayload(side1), side2: toPayload(side2), matched: true } as const;
    }
    return yield* new FingerprintMismatchError({
      message: [
        "Fingerprint mismatch.",
        `  ${side1.label}: ${side1.hash}`,
        `  ${side2.label}: ${side2.hash}`,
        "",
        "Only the hashes are recorded, so this cannot show which source changed. Run",
        "`better-update fingerprint generate --platform <ios|android> --json` in a checkout of",
        "each revision and compare the hash of each source.",
        ...(hashedWithShellEnv
          ? [
              "The local project was hashed without the project's environment variables, which a",
              "build and `update publish` include: pass --environment or --profile to add them.",
            ]
          : []),
      ].join("\n"),
      localHash: side1.hash,
      providedHash: side2.hash,
    });
  });

const toPayload = ({ label, hash }: FingerprintRef): FingerprintRef => ({ label, hash });

interface ResolveSidesParams {
  readonly idRefs: readonly Effect.Effect<RecordedRef, AuthRequiredError | FingerprintError>[];
  readonly positionalHash: string | undefined;
  readonly local: LocalProject;
  readonly platform: Platform | undefined;
}

/**
 * Resolve the two comparison sides from the supplied id refs, the positional
 * hash, and the local project, following EAS's argument precedence:
 *
 * - 2 ids -> both sides from the server.
 * - 1 id -> server side vs the local project, hashed for the record's platform.
 * - 1 hash (no ids) -> the provided hash vs the local project.
 * - nothing -> error (nothing to compare).
 */
const resolveSides = ({ idRefs, positionalHash, local, platform }: ResolveSidesParams) =>
  Effect.gen(function* () {
    const [firstRef, secondRef] = idRefs;
    if (firstRef !== undefined && secondRef !== undefined) {
      return { side1: yield* firstRef, side2: yield* secondRef } satisfies ResolvedSides;
    }
    if (firstRef !== undefined) {
      const side1 = yield* firstRef;
      const side2 = yield* localRef(local, yield* recordedPlatform(side1, platform));
      return { side1, side2 } satisfies ResolvedSides;
    }
    if (positionalHash !== undefined && positionalHash.length > 0) {
      const side1: FingerprintRef = { label: "provided hash", hash: positionalHash };
      const side2 = yield* localRef(local, platform);
      return { side1, side2 } satisfies ResolvedSides;
    }
    return yield* new FingerprintError({
      message:
        "Nothing to compare. Pass a fingerprint hash, or --build-id / --update-id (one to compare against the local project, two to compare server-side).",
    });
  });
