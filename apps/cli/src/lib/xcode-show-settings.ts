/** Resolved build settings as `xcodebuild` itself reports them. */
import { asRecord } from "@better-update/type-guards";
import { Effect } from "effect";

import { execFailureDetail, runTool } from "./exec-tool";
import { BuildFailedError } from "./exit-codes";

export interface TargetSettings {
  readonly targetName: string;
  readonly settings: Record<string, unknown>;
}

/** The settings of every target that `args` (a scheme, or some targets) name. */
export const showBuildSettings = (args: readonly string[], env: Record<string, string>) =>
  Effect.gen(function* () {
    const result = yield* runTool("xcodebuild", [...args, "-showBuildSettings", "-json"], env);
    const parsed: unknown = yield* Effect.try({
      try: (): unknown => JSON.parse(result.stdout.slice(result.stdout.indexOf("["))),
      catch: () =>
        new BuildFailedError({
          step: "xcodebuild -showBuildSettings",
          exitCode: result.exitCode,
          message: `Could not read the project's build settings: ${execFailureDetail(result)}`,
        }),
    });
    return (Array.isArray(parsed) ? parsed : []).flatMap((entry): readonly TargetSettings[] => {
      const record = asRecord(entry);
      const targetName = record?.["target"];
      return typeof targetName === "string"
        ? [{ targetName, settings: asRecord(record?.["buildSettings"]) ?? {} }]
        : [];
    });
  });
