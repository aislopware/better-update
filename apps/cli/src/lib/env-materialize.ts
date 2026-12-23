import path from "node:path";

import { asRecord } from "@better-update/type-guards";
import { FileSystem, Effect } from "effect";
import { partition } from "es-toolkit";

import { setEnvVars } from "./dotenv-file";
import { BuildFailedError } from "./exit-codes";
import { formatCause } from "./format-error";
import { printHuman, printNotice } from "./output";
import { writePrivateFile } from "./private-file";

import type { OutputMode } from "./output-mode";

/**
 * Does the staged project consume a root `.env` at native-build time via
 * react-native-config? Only those projects need env materialization:
 *
 * - Expo reads `process.env` / app.config and regenerates native at prebuild.
 * - A bare project WITHOUT react-native-config reads its config another way
 *   (process.env injection / hardcoded), so writing a stray `.env` there could
 *   shadow unrelated config — leave it untouched.
 *
 * react-native-config is always a direct dependency when used, so package.json is
 * the reliable signal. Mirrors `hasExpoDependency` in detect-project-type.ts; a
 * missing/unparseable package.json is treated as "no".
 */
export const usesReactNativeConfig = (
  projectRoot: string,
): Effect.Effect<boolean, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs
      .readFileString(path.join(projectRoot, "package.json"))
      .pipe(Effect.orElseSucceed(() => ""));
    if (text.length === 0) {
      return false;
    }
    const parsed = yield* Effect.try((): unknown => JSON.parse(text)).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    const pkg = asRecord(parsed);
    const deps = asRecord(pkg?.["dependencies"]);
    const devDeps = asRecord(pkg?.["devDependencies"]);
    return (
      deps?.["react-native-config"] !== undefined || devDeps?.["react-native-config"] !== undefined
    );
  });

export interface MaterializeEnvFileParams {
  /** Staging project root (contains `package.json` and the `.env` to write). */
  readonly projectRoot: string;
  /** User-defined env vars to materialize (decrypted remote vars + profile.env). */
  readonly envVars: Record<string, string>;
}

/**
 * Materialize the decrypted environment into the staged project's `.env` so a
 * bare react-native-config build reads the SAME values the Expo path gets via
 * `process.env`. react-native-config reads the `.env` FILE at build time (not
 * `process.env`), so without this a bare project would ship with whatever `.env`
 * was committed (or none) regardless of the server's environment.
 *
 * Supports both bare shapes:
 * - WITH react-native-config → values are merged into `.env` (server wins on a
 *   key collision; any committed local-only keys are preserved).
 * - WITHOUT react-native-config → no-op; the build still gets the env via the
 *   existing process.env injection, so nothing is lost and no stray file appears.
 *
 * The file is read line by line, so a value with a line break is left out with a
 * notice: many such variables (a PEM key) are not meant for the app. A failed write
 * fails the build, which would otherwise ship the committed values. Expo never reaches
 * here (the caller gates on non-Expo). An empty env set is a clean no-op.
 */
export const materializeEnvFile = (
  params: MaterializeEnvFileParams,
): Effect.Effect<void, BuildFailedError, FileSystem.FileSystem | OutputMode> =>
  Effect.gen(function* () {
    const variables = Object.entries(params.envVars).map(
      // A pasted value often ends in a line break, which the reader ignores.
      ([key, value]) => [key, value.replace(/[\r\n]+$/u, "")] as const,
    );
    if (variables.length === 0) {
      return;
    }
    const uses = yield* usesReactNativeConfig(params.projectRoot);
    if (!uses) {
      return;
    }
    const [multiLine, entries] = partition(variables, ([, value]) => /[\r\n]/u.test(value));
    if (multiLine.length > 0) {
      yield* printNotice(
        `Left out ${multiLine.map(([key]) => key).join(", ")}: the .env that react-native-config reads cannot hold a value with a line break. A value already in the committed .env stays.`,
      );
    }
    const fs = yield* FileSystem.FileSystem;
    const envPath = path.join(params.projectRoot, ".env");
    const current = yield* fs.readFileString(envPath).pipe(Effect.orElseSucceed(() => ""));
    const next = setEnvVars(current, entries);
    if (next === current) {
      return;
    }
    yield* writePrivateFile(envPath, next).pipe(
      Effect.mapError(
        (cause) =>
          new BuildFailedError({
            step: "react-native-config .env",
            exitCode: 1,
            message: `Could not write the environment variables to ${envPath}: ${formatCause(cause)}`,
          }),
      ),
    );
    yield* printHuman(
      `Materialized ${String(entries.length)} environment variable(s) into .env for react-native-config.`,
    );
  });
