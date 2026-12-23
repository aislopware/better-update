import { spawn } from "node:child_process";

import { Effect } from "effect";

const openerFor = (
  platform: NodeJS.Platform,
  url: string,
): readonly [command: string, args: readonly string[]] => {
  if (platform === "darwin") {
    return ["open", [url]];
  }
  if (platform === "win32") {
    return ["cmd", ["/c", "start", "", url]];
  }
  return ["xdg-open", [url]];
};

/**
 * Open `url` in the default browser and report whether the opener started.
 *
 * Detached and never waited for: `xdg-open` may run the browser in the
 * foreground, so waiting would block until it is closed, and an effect child
 * process would take the browser down with its process group. A missing opener
 * arrives as an `error` event, which is uncaught unless something listens; one
 * that the system refuses to execute makes `spawn` itself throw.
 */
export const openUrl = (url: string, platform: NodeJS.Platform): Effect.Effect<boolean> =>
  Effect.try(() => {
    const [command, args] = openerFor(platform, url);
    return spawn(command, [...args], { detached: true, stdio: "ignore" });
  }).pipe(
    Effect.flatMap((child) =>
      Effect.callback<boolean>((resume) => {
        child.once("spawn", () => {
          resume(Effect.succeed(true));
        });
        child.once("error", () => {
          resume(Effect.succeed(false));
        });
        child.unref();
      }),
    ),
    Effect.orElseSucceed(() => false),
  );
