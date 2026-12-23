import { Effect } from "effect";
import { Flag } from "effect/cli";

import { optionalFlag } from "../../lib/params";
import { pullSelectedEnv } from "../../lib/profile-env";
import { readProjectId } from "../../lib/project-link";
import { apiClient } from "../../services/api-client";

/** `--environment` / `--profile`, with the meaning they have on `update publish`. */
export const envSelectionFlags = {
  environment: Flag.String("environment").pipe(
    Flag.withDescription(
      "Compute the local fingerprint with this environment's variables, as `update publish` does (default without --profile: the shell environment only)",
    ),
    optionalFlag,
  ),
  profile: Flag.String("profile").pipe(
    Flag.withDescription(
      "eas.json build profile: its environment picks the env scope and its env block overlays the server vars, as in `update publish`",
    ),
    optionalFlag,
  ),
};

export interface EnvSelection {
  readonly environment: string | undefined;
  readonly profile: string | undefined;
}

/** The variables the flags select; without them no request is made and there are none. */
export const pullFingerprintEnv = (projectRoot: string, selection: EnvSelection) =>
  Effect.gen(function* () {
    if (selection.environment === undefined && selection.profile === undefined) {
      return {};
    }
    const { envVars } = yield* pullSelectedEnv(yield* apiClient, {
      projectRoot,
      projectId: yield* readProjectId,
      environment: selection.environment,
      profileName: selection.profile,
    });
    return envVars;
  });
