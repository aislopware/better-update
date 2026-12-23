import { Effect } from "effect";
import { Argument, Command } from "effect/cli";

import { printHumanKeyValue } from "../../lib/output";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";

export const installLinkCommand = Command.make(
  "install-link",
  {
    id: Argument.String("id").pipe(Argument.withDescription("Build ID")),
  },
  Effect.fn(
    function* (args) {
      const api = yield* apiClient;
      const result = yield* api.builds.getInstallLink({ params: { id: args.id } });
      const { artifactUrl, installUrl, expires } = result;
      // eslint-disable-next-line eslint/no-warning-comments -- keeps the removal findable when that release is cut
      // TODO: remove the label keys from the JSON result in the next minor release.
      const labelled = {
        "Artifact URL": artifactUrl,
        "Install URL": installUrl ?? "-",
        Expires: String(expires),
      };
      yield* printHumanKeyValue(Object.entries(labelled));
      return { artifactUrl, installUrl, expires, ...labelled };
    },
    runCommand({ json: "value" }),
  ),
).pipe(Command.withDescription("Get install/artifact URLs for a build"));
