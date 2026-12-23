import { Effect } from "effect";

import { ascApiKeyChoice, makeAppleTeamLabeler } from "../lib/credential-choices";
import { MissingCredentialsError } from "../lib/exit-codes";
import { promptSelect } from "../lib/prompts";

import type { ApiClient } from "../services/api-client";

/**
 * The ASC API key to revoke a certificate of `appleTeamId` (the internal team
 * id) with. Keys of other teams cannot see the certificate, so they are never
 * offered. A key stored without a team may belong to it, but only the user can
 * tell, so even a lone one is asked for rather than taken.
 */
export const pickRevocationAscKey = (api: ApiClient, appleTeamId: string) =>
  Effect.gen(function* () {
    const [keys, teams] = yield* Effect.all([api.ascApiKeys.list(), api.appleTeams.list()], {
      concurrency: 2,
    });
    const teamLabel = makeAppleTeamLabeler(teams.items);
    const ofTeam = keys.items.filter((key) => key.appleTeamId === appleTeamId);
    const [only] = ofTeam;
    if (only !== undefined && ofTeam.length === 1) {
      return only.id;
    }
    const candidates =
      ofTeam.length > 0 ? ofTeam : keys.items.filter((key) => key.appleTeamId === null);
    if (candidates.length === 0) {
      return yield* new MissingCredentialsError({
        message: `No ASC API key for Apple team ${teamLabel(appleTeamId)}, which this certificate belongs to.`,
        hint: "Upload one of that team's keys with `better-update credentials upload-asc-key --apple-team-identifier <team id>`, or revoke the certificate in the Apple Developer portal.",
      });
    }
    return yield* promptSelect<string>(
      "Select an ASC API key to call Apple with",
      candidates.map((key) =>
        ascApiKeyChoice(key, key.appleTeamId === null ? undefined : teamLabel(key.appleTeamId)),
      ),
    );
  });
