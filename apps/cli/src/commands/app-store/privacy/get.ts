import { Effect } from "effect";
import { Command } from "effect/cli";

import { APPLE_ID_APP_ARGS } from "../../../application/app-store-connect";
import { getPrivacy } from "../../../application/app-store-privacy";
import { openCookieAppSession } from "../../../application/asc-cookie-session";
import { printHuman, printHumanList } from "../../../lib/output";
import { runCommand } from "../../../lib/run-command";

export const privacyGetCommand = Command.make(
  "get",
  {
    ...APPLE_ID_APP_ARGS,
  },
  Effect.fn(
    function* (args) {
      const session = yield* openCookieAppSession(args);
      const privacy = yield* getPrivacy(session.ctx, session.appId);
      yield* printHuman(
        privacy.published
          ? `App Privacy label is published (last: ${privacy.lastPublished ?? "—"}).`
          : "App Privacy label is not published.",
      );
      yield* printHumanList(
        ["Category", "Protection", "Purpose"],
        privacy.usages.map((usage) => [
          usage.category ?? "—",
          usage.protection ?? "—",
          usage.purpose ?? "—",
        ]),
        "No data usages declared.",
      );
      return privacy;
    },
    runCommand({ json: "value" }),
  ),
).pipe(Command.withDescription("Show the declared App Privacy data usages and publish state"));
