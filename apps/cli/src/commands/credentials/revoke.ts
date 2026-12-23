import { Effect } from "effect";
import { Command, Flag } from "effect/cli";

import { pickRevocationAscKey } from "../../application/revocation-asc-key";
import { applePortalExitCodes } from "../../lib/command-errors";
import { ascApiKeyChoice, makeAppleTeamLabeler, pushKeyChoice } from "../../lib/credential-choices";
import { revokeLocalApnsKey } from "../../lib/credentials-generator-apns";
import { revokeLocalDistributionCertificate } from "../../lib/credentials-generator-apple-revoke";
import { revokeLocalAscApiKey } from "../../lib/credentials-generator-asc-key";
import { CredentialValidationError } from "../../lib/exit-codes";
import { printHuman, printHumanKeyValue } from "../../lib/output";
import { optionalFlag } from "../../lib/params";
import { promptConfirm, promptSelect } from "../../lib/prompts";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";
import { AppleAuth } from "../../services/apple-auth";

import type { CredentialChoice } from "../../lib/credential-choices";
import type { ApiClient } from "../../services/api-client";

/** The explicit key, or one that can answer for the certificate's Apple team. */
const resolveRevocationKeyId = (
  api: ApiClient,
  params: { readonly certificateId: string; readonly explicit: string | undefined },
) =>
  Effect.gen(function* () {
    if (params.explicit !== undefined && params.explicit.length > 0) {
      return params.explicit;
    }
    const { items } = yield* api.appleDistributionCertificates.list();
    const certificate = items.find((entry) => entry.id === params.certificateId);
    if (certificate === undefined) {
      return yield* new CredentialValidationError({
        message: `Certificate ${params.certificateId} not found.`,
      });
    }
    return yield* pickRevocationAscKey(api, certificate.appleTeamId);
  });

/**
 * What to revoke. `--id` names it outright; without it the user picks among
 * several and always confirms, because a lone stored key is not consent to
 * destroy it.
 */
const resolveRevokeTarget = <Item extends { readonly id: string }>(params: {
  readonly items: readonly Item[];
  readonly id: string | undefined;
  readonly noun: string;
  readonly choice: (item: Item) => CredentialChoice;
  readonly keepLocal: boolean;
}) =>
  Effect.gen(function* () {
    const { items, noun } = params;
    const [first] = items;
    if (first === undefined) {
      return yield* new CredentialValidationError({
        message: `No ${noun}s stored. Nothing to revoke.`,
      });
    }
    const explicit = params.id !== undefined && params.id.length > 0 ? params.id : undefined;
    const targetId =
      explicit ??
      (items.length === 1
        ? first.id
        : yield* promptSelect<string>(`Select the ${noun} to revoke`, items.map(params.choice)));
    const target = items.find((entry) => entry.id === targetId);
    if (target === undefined) {
      return yield* new CredentialValidationError({ message: `${noun} ${targetId} not found.` });
    }
    if (explicit === undefined) {
      const confirmed = yield* promptConfirm(
        `Revoke ${noun} ${params.choice(target).label} on Apple${params.keepLocal ? "" : " and delete the stored copy"}? This cannot be undone.`,
        { initialValue: false },
      );
      if (!confirmed) {
        yield* printHuman("Aborted. Nothing was revoked.");
        return undefined;
      }
    }
    return target;
  });

/** What a declined confirmation reports under --json. */
const CANCELLED = { revokedOnApple: false, deletedLocally: false, reason: "cancelled" } as const;

const distributionCertificateCommand = Command.make(
  "distribution-certificate",
  {
    id: Flag.String("id").pipe(Flag.withDescription("Local distribution certificate ID")),
    "asc-key-id": Flag.String("asc-key-id").pipe(
      Flag.withDescription(
        "ASC API key to call Apple with, of the certificate's Apple team (default: the stored key of that team; prompts when that is not one clear answer)",
      ),
      optionalFlag,
    ),
    "keep-local": Flag.Boolean("keep-local").pipe(
      Flag.withDescription("Revoke on Apple but keep the credential in this account"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(
    function* (args) {
      const api = yield* apiClient;
      const ascApiKeyId = yield* resolveRevocationKeyId(api, {
        certificateId: args.id,
        explicit: args["asc-key-id"],
      });
      const result = yield* revokeLocalDistributionCertificate(api, {
        ascApiKeyId,
        distributionCertificateId: args.id,
        keepLocal: args["keep-local"],
      });
      yield* printHuman("Distribution certificate revoke complete.");
      yield* printHumanKeyValue([
        ["Local ID", result.localId],
        ["Serial", result.serialNumber],
        ["Revoked on Apple", result.revokedOnApple ? "yes" : "no (not present on portal)"],
        ["Deleted locally", result.deletedLocally ? "yes" : "no (--keep-local)"],
      ]);
      return result;
    },
    runCommand({ json: "value" }),
  ),
).pipe(
  Command.withDescription(
    "Revoke an iOS distribution certificate on the Apple Developer Portal and delete it from this account",
  ),
);

const pushKeyCommand = Command.make(
  "push-key",
  {
    id: Flag.String("id").pipe(
      Flag.withDescription("Local push key ID (picked and confirmed interactively if omitted)"),
      optionalFlag,
    ),
    "keep-local": Flag.Boolean("keep-local").pipe(
      Flag.withDescription("Revoke on Apple but keep the credential in this account"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(
    function* (args) {
      const api = yield* apiClient;
      const { items } = yield* api.applePushKeys.list();
      const teamLabel = makeAppleTeamLabeler((yield* api.appleTeams.list()).items);
      const target = yield* resolveRevokeTarget({
        items,
        id: args.id,
        noun: "APNs push key",
        choice: (key) => pushKeyChoice(key, teamLabel(key.appleTeamId)),
        keepLocal: args["keep-local"],
      });
      if (target === undefined) {
        return CANCELLED;
      }
      const auth = yield* AppleAuth;
      const session = yield* auth.ensureLoggedIn();
      const result = yield* revokeLocalApnsKey(api, {
        context: auth.buildRequestContext(session),
        pushKeyId: target.id,
        keyId: target.keyId,
        keepLocal: args["keep-local"],
      });
      yield* printHuman("APNs push key revoke complete.");
      yield* printHumanKeyValue([
        ["Local ID", result.localId],
        ["Key ID", result.keyId],
        ["Revoked on Apple", result.revokedOnApple ? "yes" : "no (not present on portal)"],
        ["Deleted locally", result.deletedLocally ? "yes" : "no (--keep-local)"],
      ]);
      return result;
    },
    runCommand({ json: "value" }),
  ),
).pipe(
  Command.withDescription(
    "Revoke an APNs auth key on the Apple Developer Portal (via Apple ID login) and delete it from this account",
  ),
);

const ascKeyCommand = Command.make(
  "asc-key",
  {
    id: Flag.String("id").pipe(
      Flag.withDescription("Local ASC API key ID (picked and confirmed interactively if omitted)"),
      optionalFlag,
    ),
    "keep-local": Flag.Boolean("keep-local").pipe(
      Flag.withDescription("Revoke on Apple but keep the credential in this account"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(
    function* (args) {
      const api = yield* apiClient;
      const { items } = yield* api.ascApiKeys.list();
      const teamLabel = makeAppleTeamLabeler((yield* api.appleTeams.list()).items);
      const target = yield* resolveRevokeTarget({
        items,
        id: args.id,
        noun: "App Store Connect API key",
        choice: (key) =>
          ascApiKeyChoice(key, key.appleTeamId === null ? undefined : teamLabel(key.appleTeamId)),
        keepLocal: args["keep-local"],
      });
      if (target === undefined) {
        return CANCELLED;
      }
      const auth = yield* AppleAuth;
      const session = yield* auth.ensureLoggedIn();
      const result = yield* revokeLocalAscApiKey(api, {
        context: auth.buildRequestContext(session),
        ascApiKeyId: target.id,
        keepLocal: args["keep-local"],
      });
      yield* printHuman("App Store Connect API key revoke complete.");
      yield* printHumanKeyValue([
        ["Local ID", result.localId],
        ["Key ID", result.keyId],
        ["Revoked on Apple", result.revokedOnApple ? "yes" : "no (not present on Apple)"],
        ["Deleted locally", result.deletedLocally ? "yes" : "no (--keep-local)"],
      ]);
      return result;
    },
    runCommand({ json: "value" }),
  ),
).pipe(
  Command.withDescription(
    "Revoke an App Store Connect API key on Apple (via Apple ID login) and delete it from this account",
  ),
);

export const revokeCommand = Command.make("revoke").pipe(
  Command.withDescription("Revoke credentials on the upstream provider"),
  Command.withSubcommands([distributionCertificateCommand, pushKeyCommand, ascKeyCommand]),
  Command.provide(applePortalExitCodes),
);
