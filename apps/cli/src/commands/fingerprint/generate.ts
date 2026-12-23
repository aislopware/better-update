import { Effect } from "effect";
import { Command, Flag } from "effect/cli";

import { runFingerprintForPlatform, runFingerprintFull } from "../../lib/fingerprint";
import { printHuman } from "../../lib/output";
import { optionalFlag } from "../../lib/params";
import { runCommand } from "../../lib/run-command";
import { CliRuntime } from "../../services/cli-runtime";
import { envSelectionFlags, pullFingerprintEnv } from "./selected-env";

import type { Platform } from "../../lib/build-profile";
import type { EnvSelection } from "./selected-env";

export const generateCommand = Command.make(
  "generate",
  {
    platform: Flag.Literals("platform", ["ios", "android"]).pipe(
      Flag.withDescription(
        "Compute the fingerprint for a single platform, matching the per-platform hash on builds/updates",
      ),
      optionalFlag,
    ),
    ...envSelectionFlags,
  },
  (args) => runGenerate(args).pipe(runCommand({ json: "value" })),
).pipe(Command.withDescription("Compute a fingerprint for the current project"));

interface GenerateArgs extends EnvSelection {
  readonly platform: Platform | undefined;
}

export const runGenerate = (args: GenerateArgs) =>
  Effect.gen(function* () {
    const runtime = yield* CliRuntime;
    const projectRoot = yield* runtime.cwd;
    const { platform } = args;
    const envVars = yield* pullFingerprintEnv(projectRoot, args);
    const result =
      platform === undefined
        ? yield* runFingerprintFull({ projectRoot, envVars })
        : yield* runFingerprintForPlatform({ projectRoot, platform, envVars });
    yield* printHuman(result.hash);
    if (result.sources.length > 0) {
      yield* printHuman(`${result.sources.length} sources`);
    }
    return result;
  });
