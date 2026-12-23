import { Console, Data, Effect } from "effect";

import { MinVersionCheck } from "../services/min-version-check";
import { installCommand } from "./distribution";
import { isNewerVersion } from "./semver-compare";

const formatBlock = (current: string, requireAbove: string, command: string): string =>
  [
    "",
    `╭─ Unsupported version: @better-update/cli ${current}`,
    `│  This server requires a version newer than ${requireAbove}. Please upgrade to continue.`,
    `│  Run: ${command}`,
    "╰─",
    "",
  ].join("\n");

/** The server has retired this CLI version. */
export class CliRetiredError extends Data.TaggedError("CliRetiredError")<{
  readonly message: string;
}> {}

/**
 * Enforce the server-published version killswitch. Fails (and prints an upgrade
 * notice to stderr) when the running version is NOT strictly newer than the
 * server's `requireCliVersionAbove` threshold — the caller then exits non-zero,
 * hard-blocking every command. Passes when the version is allowed OR the
 * threshold could not be resolved (server unreachable, no cache): the gate fails
 * OPEN so an outage never bricks an otherwise-current CLI.
 */
export const enforceMinVersion = (
  currentVersion: string,
): Effect.Effect<void, CliRetiredError, MinVersionCheck> =>
  Effect.gen(function* () {
    const minVersionCheck = yield* MinVersionCheck;
    const requireAbove = yield* minVersionCheck.requireVersionAbove;
    if (requireAbove === undefined || isNewerVersion(currentVersion, requireAbove)) {
      return;
    }
    const command = installCommand();
    yield* Console.error(formatBlock(currentVersion, requireAbove, command));
    yield* new CliRetiredError({
      message: `This server requires a CLI version newer than ${requireAbove}, and this is ${currentVersion}. Upgrade it: ${command}`,
    });
  });
