import path from "node:path";

import { FileSystem, Effect } from "effect";

import { setEnvVar } from "./dotenv-file";
import { readVersionStatements } from "./gradle-version-fields";
import { printHuman } from "./output";
import { printWarn } from "./warning-style";

import type { VersionField, VersionStatement } from "./gradle-version-fields";
import type { OutputMode } from "./output-mode";

export interface ApplyAndroidVersionParams {
  /** Staging project root (the directory that contains `android/` and `.env`). */
  readonly projectRoot: string;
  /** Gradle module whose build.gradle sets the version. Default "app". */
  readonly module?: string | undefined;
  /** Product flavor (or combined variant) being built; its own version wins over `defaultConfig`. */
  readonly flavor?: string | undefined;
  /** Resolved `versionName` to materialize (e.g. "6.0.4"); undefined skips it. */
  readonly versionName?: string | undefined;
  /** Resolved `versionCode` to materialize (e.g. "17"); undefined skips it. */
  readonly versionCode?: string | undefined;
}

type EnvKey = readonly [key: string, value: string];

interface FieldPlan {
  /** build.gradle content after patching any literals in place. */
  readonly gradle: string;
  /** `.env` keys to write for react-native-config env-driven values. */
  readonly envKeys: readonly EnvKey[];
  /** Whether a flavor that may be the built one sets the field itself. */
  readonly contested: boolean;
  /** Whether a line after the `defaultConfig` block sets the field again. */
  readonly reassigned: boolean;
}

/**
 * Materialize one version field: patch a `build.gradle` literal in place, or
 * collect the referenced `.env` key when the value is `project.env.get(...)`.
 * Only the reason when the build would not end up with `value`: a store cannot
 * take a wrong version back, so nothing is patched on a guess.
 */
const planField = (
  gradle: string,
  field: VersionField,
  value: string,
  flavor: string | undefined,
): FieldPlan | "unresolved" | "overridden" => {
  const { effective, inBuiltFlavor, inPossibleFlavor, afterBlock } = readVersionStatements(
    gradle,
    field,
    flavor,
  );
  if (
    effective.length === 0 ||
    effective.some(({ key, literal }) => key === undefined && !literal)
  ) {
    return "unresolved";
  }
  const envKeys = effective.flatMap(({ key }) =>
    key === undefined ? [] : [[key, value] as const],
  );
  // A flavor that reads a key written here gets the same version.
  const differs = ({ key }: VersionStatement) => !envKeys.some(([written]) => written === key);
  if (inBuiltFlavor.some(differs)) {
    return "overridden";
  }
  return {
    // From the last one back, so that the offsets before it stay right.
    gradle: effective.toReversed().reduce((text, { start, end, key }) => {
      const quote = field === "versionName" ? text.charAt(start) : "";
      return key === undefined
        ? `${text.slice(0, start)}${quote}${value}${quote}${text.slice(end)}`
        : text;
    }, gradle),
    envKeys,
    contested: inPossibleFlavor.some(differs),
    reassigned: afterBlock.some(differs),
  };
};

interface VersionPlan extends Omit<FieldPlan, "contested" | "reassigned"> {
  /** What was applied, as `field=value`. */
  readonly applied: readonly string[];
  /** Fields that are set in no way that can be replaced. */
  readonly unresolved: readonly VersionField[];
  /** Fields the built flavor sets itself. */
  readonly overridden: readonly VersionField[];
  /** Applied fields that a flavor sets too, which may be the built one. */
  readonly contested: readonly VersionField[];
  /** Applied fields that a line after the `defaultConfig` block sets again. */
  readonly reassigned: readonly VersionField[];
}

/** Plan both version fields against the build.gradle content. */
const planVersions = (gradle: string, params: ApplyAndroidVersionParams): VersionPlan => {
  const initial: VersionPlan = {
    gradle,
    envKeys: [],
    applied: [],
    unresolved: [],
    overridden: [],
    contested: [],
    reassigned: [],
  };
  return (["versionCode", "versionName"] as const).reduce((plan, field): VersionPlan => {
    const value = params[field];
    if (value === undefined) {
      return plan;
    }
    const next = planField(plan.gradle, field, value, params.flavor);
    return typeof next === "string"
      ? { ...plan, [next]: [...plan[next], field] }
      : {
          ...plan,
          gradle: next.gradle,
          envKeys: [...plan.envKeys, ...next.envKeys],
          applied: [...plan.applied, `${field}=${value}`],
          contested: next.contested ? [...plan.contested, field] : plan.contested,
          reassigned: next.reassigned ? [...plan.reassigned, field] : plan.reassigned,
        };
  }, initial);
};

const writeEnvKeys = (envPath: string, envKeys: readonly EnvKey[]) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const current = yield* fs.readFileString(envPath).pipe(Effect.orElseSucceed(() => ""));
    const next = envKeys.reduce((acc, [key, value]) => setEnvVar(acc, key, value), current);
    yield* fs.writeFileString(envPath, next).pipe(Effect.orElseSucceed(() => undefined));
  });

const reportResult = (plan: VersionPlan, patchedGradle: boolean) => {
  const where = [
    ...(patchedGradle ? ["build.gradle"] : []),
    ...(plan.envKeys.length === 0 ? [] : [`.env (${plan.envKeys.map(([key]) => key).join(", ")})`]),
  ].join(" + ");
  return printHuman(`Applied eas.json version (${plan.applied.join(", ")}) to ${where}`);
};

/** Say which fields the artifact may not have from eas.json: the build record shows them all the same. */
const warnAboutGaps = (plan: VersionPlan, gradlePath: string) =>
  Effect.gen(function* () {
    if (plan.unresolved.length > 0) {
      yield* printWarn(
        `Could not locate ${plan.unresolved.join(" / ")} in ${gradlePath} ` +
          "(no single literal or whole react-native-config `project.env.get(...)` value found) — " +
          "the artifact keeps the version Gradle computes, while the build record shows the eas.json one.",
      );
    }
    if (plan.overridden.length > 0) {
      yield* printWarn(
        `The flavor being built sets its own ${plan.overridden.join(" / ")} in ${gradlePath}, which wins over defaultConfig — ` +
          "the artifact keeps the flavor's version, while the build record shows the eas.json one.",
      );
    }
    if (plan.contested.length > 0) {
      yield* printWarn(
        `A product flavor in ${gradlePath} sets its own ${plan.contested.join(" / ")}, which wins over defaultConfig — ` +
          "if this build uses that flavor, the artifact has the flavor's version, while the build record shows the eas.json one.",
      );
    }
    if (plan.reassigned.length > 0) {
      yield* printWarn(
        `${gradlePath} sets ${plan.reassigned.join(" / ")} again after the defaultConfig block, which wins over the block — ` +
          "the artifact has that later version, while the build record shows the eas.json one.",
      );
    }
  });

/**
 * Materialize an eas.json Android version / versionCode override into the staged
 * project so the built APK/AAB matches eas.json. Two shapes are supported:
 *
 * - Literal `versionCode` / `versionName` in the module's `build.gradle` → the
 *   literal is patched in place.
 * - react-native-config `project.env.get("KEY")` → the referenced key is written
 *   into the staged `.env`, which the dotenv.gradle reader consumes at build time.
 *
 * Best-effort and non-fatal: a project whose version is wired some other way is
 * left untouched with a warning, never failing the build, and so is a field that
 * the built flavor sets itself. Expo and custom builds never reach here (the
 * caller gates on non-Expo, native-strategy builds).
 */
export const applyAndroidVersion = (
  params: ApplyAndroidVersionParams,
): Effect.Effect<void, never, FileSystem.FileSystem | OutputMode> =>
  Effect.gen(function* () {
    if (params.versionName === undefined && params.versionCode === undefined) {
      return;
    }
    const fs = yield* FileSystem.FileSystem;
    const gradlePath = path.join(
      params.projectRoot,
      "android",
      params.module ?? "app",
      "build.gradle",
    );
    const original = yield* fs
      .readFileString(gradlePath)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (original === undefined) {
      yield* printWarn(
        `Could not read ${gradlePath} to apply the eas.json version override — leaving native version as-is.`,
      );
      return;
    }

    const plan = planVersions(original, params);
    const patchedGradle = plan.gradle !== original;

    if (patchedGradle) {
      yield* fs
        .writeFileString(gradlePath, plan.gradle)
        .pipe(Effect.orElseSucceed(() => undefined));
    }
    if (plan.envKeys.length > 0) {
      yield* writeEnvKeys(path.join(params.projectRoot, ".env"), plan.envKeys);
    }
    if (patchedGradle || plan.envKeys.length > 0) {
      yield* reportResult(plan, patchedGradle);
    }
    yield* warnAboutGaps(plan, gradlePath);
  });
