import { rmSync, writeFileSync } from "node:fs";

import { BunRuntime } from "@effect/platform-bun";
import { Console, Effect } from "effect";

import { terminateOnHangup } from "../../../src/lib/hangup";
import { isHangupIgnored } from "../../../src/lib/hangup-ignored";

// Stands in for a build: a decrypted file lives until its scope closes.
const secretPath = String(process.argv[2]);

terminateOnHangup(process, isHangupIgnored(process.platform));

BunRuntime.runMain(
  Effect.scoped(
    Effect.gen(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          writeFileSync(secretPath, "example");
        }),
        () =>
          // Printing first proves a write to the closed terminal does not stop the cleanup.
          Console.log("cleaning up").pipe(
            Effect.andThen(Effect.sleep("50 millis")),
            Effect.andThen(
              Effect.sync(() => {
                rmSync(secretPath);
              }),
            ),
          ),
      );
      yield* Console.log("building");
      yield* Effect.never;
    }),
  ),
);
