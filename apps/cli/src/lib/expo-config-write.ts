/** Write to the project's static Expo config (`app.json`) through `@expo/config`. */
import { readFile } from "node:fs/promises";
import nodePath from "node:path";

import { asRecord, compact } from "@better-update/type-guards";
import { Effect, Result } from "effect";
import { Json5 } from "effect/encoding";

import { ProjectNotLinkedError } from "./exit-codes";
import {
  applyEnvOverlay,
  getConfigFilePaths,
  loadExpoConfigModule,
  restoreEnv,
} from "./expo-config";
import { formatCause } from "./format-error";
import { evictModulesLoadedSince, loadedModules } from "./module-cache";
import { parseRewritableJson } from "./rewritable-json";

/**
 * `modifyConfigAsync` evaluates the config too, so the same overlay and eviction
 * apply. The overlay is on until the file is written: two of these calls, as in
 * `build --platform all`, must not overlap.
 */
const modifyExpoConfig = async (
  projectRoot: string,
  patch: Record<string, unknown>,
  envVars: Record<string, string> = {},
) => {
  const expoConfig = loadExpoConfigModule();
  const loaded = loadedModules();
  const previousEnv = applyEnvOverlay(envVars);
  try {
    return await expoConfig.modifyConfigAsync(projectRoot, patch, {
      skipSDKVersionRequirement: true,
    });
  } finally {
    restoreEnv(previousEnv);
    evictModulesLoadedSince(loaded);
  }
};

/** A static config that `modifyConfigAsync` would write back with content missing. */
interface UnfaithfulConfig {
  readonly configPath: string;
  readonly text: string;
}

const LOST_CONTENT = "comments, JSON5 syntax or a number too large to be read exactly";

const readConfigText = (configPath: string): Effect.Effect<string, ProjectNotLinkedError> =>
  Effect.tryPromise({
    try: async () => {
      const text = await readFile(configPath, "utf8");
      // Without its byte order mark, which `JSON.parse` refuses.
      return text.replace(/^\uFEFF/u, "");
    },
    catch: (cause) =>
      new ProjectNotLinkedError({
        message: `Failed to read ${configPath}: ${formatCause(cause)}`,
      }),
  });

/** The project's static config when rewriting it would lose content (see {@link LOST_CONTENT}). */
const readUnfaithfulConfig = (
  projectRoot: string,
): Effect.Effect<UnfaithfulConfig | undefined, ProjectNotLinkedError> =>
  Effect.gen(function* () {
    const { staticConfigPath } = yield* getConfigFilePaths(projectRoot);
    if (staticConfigPath === null) {
      return undefined;
    }
    const text = yield* readConfigText(staticConfigPath);
    return parseRewritableJson(text) === undefined
      ? { configPath: staticConfigPath, text }
      : undefined;
  });

const linkedProjectId = (text: string): unknown => {
  const config = asRecord(Result.getOrUndefined(Json5.parse(text)));
  const expo = asRecord(config?.["expo"]) ?? config;
  return asRecord(asRecord(expo?.["extra"])?.["betterUpdate"])?.["projectId"];
};

export interface WriteProjectIdResult {
  readonly type: "success" | "warn";
  readonly configPath: string | null;
  readonly message?: string;
}

const buildManualPasteHint = (id: string, problem: string): string =>
  [
    `${problem}.`,
    "Add this to your config manually:",
    "",
    `  extra: { betterUpdate: { projectId: "${id}" } }`,
  ].join("\n");

/**
 * Set `extra.betterUpdate.projectId` in the static Expo config. Fails, and
 * writes nothing, when the file would lose content (as `eas.json` does) or is a
 * dynamic config. A file that already holds this id is left as it is.
 */
export const writeProjectId = (
  projectRoot: string,
  id: string,
): Effect.Effect<WriteProjectIdResult, ProjectNotLinkedError> =>
  Effect.gen(function* () {
    const unfaithful = yield* readUnfaithfulConfig(projectRoot);
    if (unfaithful !== undefined) {
      if (linkedProjectId(unfaithful.text) === id) {
        return { type: "success", configPath: unfaithful.configPath };
      }
      return yield* new ProjectNotLinkedError({
        message: buildManualPasteHint(
          id,
          `${nodePath.basename(unfaithful.configPath)} was not changed: it has ${LOST_CONTENT}, and rewriting it would lose content`,
        ),
      });
    }
    const result = yield* Effect.tryPromise({
      try: async () =>
        modifyExpoConfig(projectRoot, { extra: { betterUpdate: { projectId: id } } }),
      catch: (cause) =>
        new ProjectNotLinkedError({
          message: `Failed to write projectId to Expo config: ${formatCause(cause)}`,
        }),
    });

    // `modifyConfigAsync` returns 'warn' with config: null when only a dynamic
    // Config exists (it can't write to .js/.ts) and 'fail' for hard errors.
    // Both indicate the projectId did NOT get persisted — surface a manual-paste hint.
    if (result.type === "fail" || (result.type === "warn" && result.config === null)) {
      return yield* new ProjectNotLinkedError({
        message: buildManualPasteHint(
          id,
          `Cannot write projectId to a dynamic Expo config${result.message ? ` (${result.message})` : ""}`,
        ),
      });
    }

    const paths = yield* getConfigFilePaths(projectRoot);
    return {
      type: result.type,
      configPath: paths.staticConfigPath,
      ...compact({ message: result.message }),
    } satisfies WriteProjectIdResult;
  });

export interface WriteExpoConfigPatchResult {
  readonly type: "success" | "warn";
  readonly configPath: string | null;
  readonly message?: string;
  /** Set when the file had content that a rewrite cannot keep: what to tell the user. */
  readonly lostContent?: string;
}

/**
 * Merge `patch` into the static Expo config. `envVars` are the variables the
 * config was read with, for a dynamic one that is evaluated again here.
 */
export const writeExpoConfigPatch = (
  projectRoot: string,
  patch: Record<string, unknown>,
  envVars: Record<string, string> = {},
): Effect.Effect<WriteExpoConfigPatchResult, ProjectNotLinkedError> =>
  Effect.gen(function* () {
    const unfaithful = yield* readUnfaithfulConfig(projectRoot);
    const result = yield* Effect.tryPromise({
      try: async () => modifyExpoConfig(projectRoot, patch, envVars),
      catch: (cause) =>
        new ProjectNotLinkedError({
          message: `Failed to write Expo config: ${formatCause(cause)}`,
        }),
    });

    if (result.type === "fail") {
      return yield* new ProjectNotLinkedError({
        message: result.message ?? "Failed to write Expo config.",
      });
    }

    const paths = yield* getConfigFilePaths(projectRoot);
    // A dynamic config may leave the static one alone, or have it written and put back.
    const rewritten =
      unfaithful !== undefined &&
      (yield* readConfigText(unfaithful.configPath)) !== unfaithful.text;
    return {
      type: result.type,
      configPath: result.config === null ? null : paths.staticConfigPath,
      ...compact({
        message: result.message,
        lostContent: rewritten
          ? `${nodePath.basename(unfaithful.configPath)} had ${LOST_CONTENT}. It was rewritten as plain JSON, which does not keep them: check the change before you commit it.`
          : undefined,
      }),
    } satisfies WriteExpoConfigPatchResult;
  });
