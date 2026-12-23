import { Command, Flag } from "effect/cli";

import { runLogin } from "../application/login";
import { runCommand } from "../lib/run-command";

export const loginCommand = Command.make(
  "login",
  {
    "api-key": Flag.Boolean("api-key").pipe(
      Flag.withDescription(
        "Paste the token of another CLI login instead of opening the browser (for machines without one). Only a token from a CLI login works; in CI use BETTER_UPDATE_ROBOT",
      ),
      Flag.withDefault(false),
    ),
  },
  (args) => runLogin({ manualApiKey: args["api-key"] }).pipe(runCommand()),
).pipe(Command.withDescription("Log in to better-update"));
