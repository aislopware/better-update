import { isRecord } from "@better-update/type-guards";
import { FileSystem, Effect, Result } from "effect";
import { Json5 } from "effect/encoding";

import type { PlatformError } from "effect/PlatformError";

import { easJsonPath, readEasJson, resolveEasSubmitProfile } from "./eas-config";
import { ProjectNotLinkedError } from "./exit-codes";
import { formatCause } from "./format-error";
import { writeProjectFile } from "./private-file";
import { parseRewritableJson } from "./rewritable-json";

import type { EasSubmitProfile } from "./eas-config";
import type { BuildProfileError } from "./exit-codes";
import type { FileChangedError } from "./private-file";

/**
 * `eas.json` is better-update's single project config file — for every build
 * system, not just Expo. Besides the EAS-shaped `cli`/`build`/`submit`
 * sections it carries two CLI-owned top-level extension keys:
 *
 * - `projectId`   — the better-update project link (non-Expo projects; Expo
 *                   projects may keep it in app.json `extra.betterUpdate`).
 * - `projectType` — build-system override ("expo" | "bare" | "kmp" | "native"
 *                   | "custom") for projects auto-detection gets wrong.
 *
 * Helpers here read/write the file as a raw record so unknown keys (and the
 * extension keys) survive round-trips untouched.
 */

/**
 * Environment variable that overrides project-id resolution. Highest precedence
 * so CI and ephemeral checkouts can target a project without writing any file.
 */
export const BETTER_UPDATE_PROJECT_ID_ENV = "BETTER_UPDATE_PROJECT_ID";

const parseEasJsonRaw = (content: string): Record<string, unknown> | undefined => {
  const parsed = Result.getOrUndefined(Json5.parse(content));
  return isRecord(parsed) ? parsed : undefined;
};

/**
 * Read `eas.json` (JSON5, as EAS reads it) as a raw record if present. Returns
 * `undefined` when the file is missing or does not parse — an unlinked project is a normal
 * state, not an error (profile readers surface parse errors separately).
 */
export const readEasJsonRaw = (
  projectRoot: string,
): Effect.Effect<Record<string, unknown> | undefined, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const content = yield* fs
      .readFileString(easJsonPath(projectRoot))
      .pipe(Effect.orElseSucceed(() => ""));
    return parseEasJsonRaw(content);
  });

/** The text of `eas.json`, blank when it is missing; any other read error fails. */
const readEasJsonText = (
  filePath: string,
): Effect.Effect<string, ProjectNotLinkedError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.readFileString(filePath).pipe(
      Effect.catch((error) =>
        error.reason._tag === "NotFound"
          ? Effect.succeed("")
          : Effect.fail(
              new ProjectNotLinkedError({
                message: `Failed to read eas.json: ${formatCause(error)}`,
              }),
            ),
      ),
    );
  });

/**
 * Fail when `eas.json` exists but holds no readable JSON5 object. For a command
 * that ends in writing the file: it stops here, before it creates anything else.
 */
export const requireUsableEasJson = (
  projectRoot: string,
): Effect.Effect<void, ProjectNotLinkedError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const content = yield* readEasJsonText(easJsonPath(projectRoot));
    if (content.trim().length === 0) {
      return;
    }
    const parsed = yield* Effect.fromResult(Json5.parse(content)).pipe(
      Effect.mapError(
        (cause) =>
          new ProjectNotLinkedError({
            message: `eas.json is not valid JSON: ${formatCause(cause)}. Fix it and run the command again; nothing was changed.`,
          }),
      ),
    );
    if (!isRecord(parsed)) {
      yield* new ProjectNotLinkedError({
        message:
          "eas.json must be a JSON object at the top level. Fix it and run the command again; nothing was changed.",
      });
    }
  });

/**
 * `content` of `eas.json` as an object to change, `{}` when it is blank. Fails when
 * writing `JSON.stringify` output back would lose what the file holds: comments,
 * JSON5 syntax, a number too large to be read exactly, or content that does not parse.
 */
const parseRewritableEasJson = (
  content: string,
  patch: Record<string, unknown>,
): Effect.Effect<Record<string, unknown>, ProjectNotLinkedError> => {
  if (content.trim().length === 0) {
    return Effect.succeed({});
  }
  const parsed = parseRewritableJson(content);
  return isRecord(parsed)
    ? Effect.succeed(parsed)
    : Effect.fail(
        new ProjectNotLinkedError({
          message: `eas.json was not changed: it has comments, JSON5 syntax, a number too large to be read exactly or a syntax error, and rewriting it would lose content. Set these top-level keys by hand: ${JSON.stringify(patch)}`,
        }),
      );
};

/** The system's own reason (`ENOSPC: no space left on device`), which the message leaves out. */
const describeWriteError = (error: PlatformError): string => {
  const { cause } = error.reason;
  return cause instanceof Error ? `${error.message}: ${cause.message}` : error.message;
};

const writeFailed = (error: PlatformError) =>
  new ProjectNotLinkedError({ message: `Failed to write eas.json: ${describeWriteError(error)}` });

/** Write `value` as the whole `eas.json`; the old file stays when the write fails. */
export const writeEasJson = (
  filePath: string,
  value: unknown,
  expected?: string,
): Effect.Effect<void, FileChangedError | ProjectNotLinkedError, FileSystem.FileSystem> =>
  writeProjectFile(filePath, `${JSON.stringify(value, null, 2)}\n`, expected).pipe(
    Effect.catchTag("PlatformError", (error) => Effect.fail(writeFailed(error))),
  );

/**
 * Merge what `makePatch` returns into the existing `eas.json` (creating it if absent)
 * and write it back, returning the absolute file path. Shallow merge: patched keys win,
 * all other keys are preserved verbatim; `undefined` writes nothing. Fails, and writes
 * nothing, when the file cannot be rewritten without losing content.
 *
 * `makePatch` gets what {@link readEasJsonRaw} returns, and gets it again when another
 * process has written the file in the meantime, so that neither change is lost.
 */
const updateEasJson = (
  projectRoot: string,
  makePatch: (existing: Record<string, unknown> | undefined) => Record<string, unknown> | undefined,
): Effect.Effect<string, ProjectNotLinkedError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const filePath = easJsonPath(projectRoot);
    const content = yield* readEasJsonText(filePath);
    const patch = makePatch(parseEasJsonRaw(content));
    if (patch !== undefined) {
      const existing = yield* parseRewritableEasJson(content, patch);
      yield* writeEasJson(filePath, { ...existing, ...patch }, content);
    }
    return filePath;
  }).pipe(
    Effect.retry({ while: (error) => error._tag === "FileChangedError", times: 4 }),
    Effect.catchTag("FileChangedError", () =>
      Effect.fail(
        new ProjectNotLinkedError({
          message:
            "eas.json was not changed: another program keeps writing it. Run the command again when that is done.",
        }),
      ),
    ),
  );

/** Set the top-level keys of `patch` in `eas.json`; all other keys stay as they are. */
export const writeEasJsonPatch = (
  projectRoot: string,
  patch: Record<string, unknown>,
): Effect.Effect<string, ProjectNotLinkedError, FileSystem.FileSystem> =>
  updateEasJson(projectRoot, () => patch);

/**
 * Set `submit.<profileName>.ios.ascApiKeyId` in `eas.json`, preserving every
 * other submit profile and key. Used after auto-resolving/creating an ASC API
 * key during `submit` so the next run reuses it instead of creating another.
 */
const setSubmitProfileIosField = (
  projectRoot: string,
  profileName: string,
  key: "ascApiKeyId" | "ascAppId",
  value: string,
): Effect.Effect<string, ProjectNotLinkedError, FileSystem.FileSystem> =>
  updateEasJson(projectRoot, (existing) => {
    const submit = isRecord(existing?.["submit"]) ? existing["submit"] : {};
    const profile = isRecord(submit[profileName]) ? submit[profileName] : {};
    const ios = isRecord(profile["ios"]) ? profile["ios"] : {};
    return { submit: { ...submit, [profileName]: { ...profile, ios: { ...ios, [key]: value } } } };
  });

export const setSubmitProfileAscApiKeyId = (
  projectRoot: string,
  profileName: string,
  ascApiKeyId: string,
): Effect.Effect<string, ProjectNotLinkedError, FileSystem.FileSystem> =>
  setSubmitProfileIosField(projectRoot, profileName, "ascApiKeyId", ascApiKeyId);

/**
 * Set `submit.<profileName>.ios.ascAppId` in `eas.json`, preserving every other
 * submit profile and key. Used after auto-resolving/creating the App Store
 * Connect app during `submit` so the next run reuses it instead of re-looking-up.
 */
export const setSubmitProfileAscAppId = (
  projectRoot: string,
  profileName: string,
  ascAppId: string,
): Effect.Effect<string, ProjectNotLinkedError, FileSystem.FileSystem> =>
  setSubmitProfileIosField(projectRoot, profileName, "ascAppId", ascAppId);

/**
 * Default `build` profiles scaffolded by `init` / `build configure`. Mirrors the
 * EAS three-tier convention: `development` (dev-client, internal), `preview`
 * (internal QA) and `production` (store). Keep in sync with the build-profile
 * derivation in `build-profile.ts` (e.g. `distribution: "internal"` → ad-hoc).
 */
export const DEFAULT_BUILD_PROFILES = {
  development: {
    developmentClient: true,
    distribution: "internal",
    channel: "development",
    environment: "development",
    android: { format: "apk" },
  },
  preview: {
    distribution: "internal",
    channel: "preview",
    environment: "preview",
    android: { format: "apk" },
  },
  production: {
    channel: "production",
    environment: "production",
    android: { format: "aab" },
  },
} as const;

export const DEFAULT_PROFILE_NAMES = ["development", "preview", "production"] as const;

/** Full default `eas.json` body (cli pin + the three default build profiles). */
export const DEFAULT_EAS_JSON = {
  cli: { version: ">= 7.0.0" },
  build: DEFAULT_BUILD_PROFILES,
} as const;

export interface ScaffoldEasJsonResult {
  readonly path: string;
  readonly action: "created" | "topped-up" | "noop";
  /** Profile names written this run (`[]` for a noop). */
  readonly added: readonly string[];
}

/**
 * Ensure `eas.json` carries the default build profiles. Creates the file with
 * the full default template when absent; otherwise tops up only the missing
 * default profiles, preserving every existing profile and top-level key
 * (`projectId`, `projectType`, `submit`, …). Never overwrites a profile that is
 * already defined — call sites wanting a hard reset write `DEFAULT_EAS_JSON`.
 */
export const ensureDefaultBuildProfiles = (
  projectRoot: string,
): Effect.Effect<ScaffoldEasJsonResult, ProjectNotLinkedError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    // Set by the call that makes the patch, which a concurrent writer causes to be repeated.
    let result: Omit<ScaffoldEasJsonResult, "path"> = { action: "noop", added: [] };
    const path = yield* updateEasJson(projectRoot, (existing) => {
      if (existing === undefined) {
        result = { action: "created", added: [...DEFAULT_PROFILE_NAMES] };
        return DEFAULT_EAS_JSON;
      }
      const build = isRecord(existing["build"]) ? existing["build"] : {};
      const missing = DEFAULT_PROFILE_NAMES.filter((name) => !(name in build));
      result = { action: missing.length === 0 ? "noop" : "topped-up", added: missing };
      if (missing.length === 0) {
        return undefined;
      }
      const additions = Object.fromEntries(
        missing.map((name) => [name, DEFAULT_BUILD_PROFILES[name]]),
      );
      return {
        ...(existing["cli"] === undefined ? { cli: DEFAULT_EAS_JSON.cli } : {}),
        build: { ...build, ...additions },
      };
    });
    return { path, ...result };
  });

/**
 * Resolve the linked project id from `eas.json`'s top-level `projectId`, or
 * `undefined` when the file is absent / has no usable value.
 */
export const readEasLinkedProjectId = (
  projectRoot: string,
): Effect.Effect<string | undefined, never, FileSystem.FileSystem> =>
  readEasJsonRaw(projectRoot).pipe(
    Effect.map((config) => {
      const id = config?.["projectId"];
      return typeof id === "string" && id.length > 0 ? id : undefined;
    }),
  );

/**
 * Raw `projectType` override from `eas.json`, for `detectProjectType`.
 * Callers narrow it via `asProjectType`.
 */
export const readEasProjectType = (
  projectRoot: string,
): Effect.Effect<unknown, never, FileSystem.FileSystem> =>
  readEasJsonRaw(projectRoot).pipe(Effect.map((config) => config?.["projectType"]));

/** List available build-profile names; `[]` when no eas.json exists. */
export const listBuildProfileNames = (
  projectRoot: string,
): Effect.Effect<readonly string[], BuildProfileError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const hasEas = yield* fs
      .exists(easJsonPath(projectRoot))
      .pipe(Effect.orElseSucceed(() => false));
    if (!hasEas) {
      return [];
    }
    const config = yield* readEasJson(projectRoot);
    return Object.keys(config.build ?? {});
  });

/** Resolve a submit profile from `eas.json`'s `submit` section. */
export const readSubmitProfile = (
  projectRoot: string,
  profileName: string,
): Effect.Effect<EasSubmitProfile, BuildProfileError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const config = yield* readEasJson(projectRoot);
    return yield* resolveEasSubmitProfile(config.submit, profileName, "eas.json");
  });
