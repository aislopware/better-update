import path from "node:path";

import { AndroidPackageName } from "@better-update/api";
import { asRecord, compact } from "@better-update/type-guards";
import { FileSystem, Effect, Schema } from "effect";

import { printWarn } from "./warning-style";

const isValidAndroidPackageName = Schema.is(AndroidPackageName);

export interface GradleConfig {
  readonly applicationId?: string;
  readonly versionCode?: number;
  readonly versionName?: string;
}

/**
 * Parse the Groovy `build.gradle` of `gradleModule` to extract key Android config values.
 * Returns `undefined` if:
 * - Only `build.gradle.kts` exists (Kotlin DSL not supported by gradle-to-js)
 * - No build.gradle found at all
 * - Parse fails
 *
 * Informational only — never blocks the build.
 */
export const readGradleConfig = (
  androidDir: string,
  gradleModule = "app",
): Effect.Effect<GradleConfig | undefined, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const gradlePath = path.join(androidDir, gradleModule, "build.gradle");
    const ktsPath = path.join(androidDir, gradleModule, "build.gradle.kts");

    const hasGroovy = yield* fs.exists(gradlePath).pipe(Effect.orElseSucceed(() => false));
    const hasKts = yield* fs.exists(ktsPath).pipe(Effect.orElseSucceed(() => false));

    if (!hasGroovy && hasKts) {
      // Kotlin DSL — gradle-to-js cannot parse it
      return undefined;
    }

    if (!hasGroovy) {
      return undefined;
    }

    const content = yield* fs
      .readFileString(gradlePath)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (!content) {
      return undefined;
    }

    return yield* Effect.tryPromise({
      try: async () => {
        const gradle =
          // eslint-disable-next-line typescript/no-unsafe-type-assertion -- CJS require returns `any`; narrow to gradle-to-js declared shape
          require("gradle-to-js") as {
            parseText: (text: string) => Promise<Record<string, unknown>>;
          };
        return gradle.parseText(content);
      },
      catch: () => undefined,
    }).pipe(
      Effect.map(extractGradleConfig),
      Effect.orElseSucceed(() => undefined),
    );
  });

/**
 * The id an Android artifact carries, which selects its keystore and is recorded on
 * the build. An explicit eas.json `applicationId` wins: Gradle's value is read from
 * `defaultConfig`, so it is not the id of a flavor that sets its own id or suffix.
 */
export const resolveApplicationId = (params: {
  readonly override: string | undefined;
  readonly gradleConfig: GradleConfig | undefined;
  readonly androidPackage: string;
}) =>
  Effect.gen(function* () {
    if (params.override !== undefined) {
      return params.override;
    }
    const gradleId = params.gradleConfig?.applicationId;
    if (gradleId === undefined || gradleId === params.androidPackage) {
      return params.androidPackage;
    }
    yield* printWarn(
      `Gradle applicationId "${gradleId}" differs from app.json package "${params.androidPackage}". ` +
        `The Gradle value will be used in the built APK/AAB.`,
    );
    return gradleId;
  });

// ── helpers ──────────────────────────────────────────────────────

/** A literal `versionCode`; an expression such as `100 * major + minor` is unresolved. */
const extractVersionCode = (raw: unknown): number | undefined =>
  typeof raw === "string" && /^\d+$/u.test(raw) ? Number(raw) : undefined;

const extractGradleConfig = (parsed: Record<string, unknown>): GradleConfig => {
  const android = asRecord(parsed["android"]);
  const defaultConfig = asRecord(android?.["defaultConfig"]);

  const applicationId = extractApplicationId(defaultConfig?.["applicationId"]);
  const versionCode = extractVersionCode(defaultConfig?.["versionCode"]);
  const versionName = extractVersionName(defaultConfig?.["versionName"]);

  return compact({ applicationId, versionCode, versionName });
};

/**
 * Extract a literal `versionName`. The parser drops quotes, so an expression such as
 * `rootProject.ext.appVersion` looks like a plain string; a Groovy name cannot start
 * with a digit, and `$` marks interpolation.
 */
const extractVersionName = (raw: unknown): string | undefined =>
  typeof raw === "string" && /^v?\d[^$]*$/u.test(raw) ? raw : undefined;

/**
 * Extract a usable Android `applicationId` from the parsed Gradle value.
 *
 * react-native-config and similar setups make the id dynamic and env-driven
 * (e.g. `applicationId project.env.get("APP_ID")`, or a `def` variable). The
 * Groovy parser surfaces the raw expression text (`project.env.get("APP_ID")`,
 * `appId`, …), which is not a real package name. Treat anything that isn't a
 * valid reverse-domain package as unresolved so callers fall back to the
 * Expo/eas config value instead of building with — or validating — junk.
 */
const extractApplicationId = (raw: unknown): string | undefined =>
  isValidAndroidPackageName(raw) ? raw : undefined;
