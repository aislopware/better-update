import { Effect } from "effect";
import { Command, Flag } from "effect/cli";

import { runLogout } from "../application/logout";
import { printHuman } from "../lib/output";
import { runCommand } from "../lib/run-command";
import { AppleSessionStore } from "../services/apple-session-store";

export const logoutCommand = Command.make(
  "logout",
  {
    all: Flag.Boolean("all").pipe(
      Flag.withDescription("Also clear all cached Apple Developer sessions (cookies)"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(
    function* (args) {
      const serverSessionEnded = yield* runLogout;
      const clearedApple = args.all;
      if (clearedApple) {
        const appleStore = yield* AppleSessionStore;
        yield* appleStore.clearAllSessions;
        yield* printHuman("Cleared Apple Developer sessions.");
      }
      return { loggedOut: true, serverSessionEnded, clearedAppleSession: clearedApple };
    },
    runCommand({ json: "value" }),
  ),
).pipe(Command.withDescription("End this CLI login and remove the stored auth token"));
