import { randomUUID } from "node:crypto";

import { safeJsonParse } from "@better-update/safe-json";
import { isRecord } from "@better-update/type-guards";
import { Effect } from "effect";

import type { FileSystem } from "effect";
import type { HttpClient } from "effect/http";

import { wrapUnlessAuthError } from "../lib/auth-errors";
import { UpdatePromoteError } from "../lib/exit-codes";
import { readExpoConfig } from "../lib/expo-config";
import { formatCause } from "../lib/format-error";
import { noteIfInterrupted } from "../lib/run-in-order";
import { loadOptionalSignedPayload, resignManifest } from "../lib/signed-payloads";
import { apiClient } from "../services/api-client";
import { CliRuntime } from "../services/cli-runtime";
import { ConfigStore } from "../services/config-store";
import { requireServerFeature } from "./server-support";
import { resolveCodeSigning } from "./update-publish";

import type { AuthRequiredError, ProjectNotLinkedError } from "../lib/exit-codes";
import type { SignedPayload } from "../lib/signed-payloads";
import type { ApiClientService } from "../services/api-client";

export interface RunUpdatePromoteOptions {
  readonly updateId: string;
  readonly channel: string;
  readonly manifestBodyFile: string | undefined;
  readonly signatureFile: string | undefined;
  readonly certificateChainFile: string | undefined;
  /** Sign the source's manifest again; not together with the files above. */
  readonly privateKeyPath: string | undefined;
}

export interface UpdatePromoteResult {
  readonly sourceUpdateId: string;
  readonly channel: string;
  readonly updateId: string;
}

const promoteError = (message: string) => new UpdatePromoteError({ message });

/** The source's manifest, signed again as a new update. */
const signSourceAgain = (options: RunUpdatePromoteOptions, privateKeyPath: string) =>
  Effect.gen(function* () {
    const runtime = yield* CliRuntime;
    const configStore = yield* ConfigStore;
    const projectRoot = yield* runtime.cwd;
    const codeSigning = yield* resolveCodeSigning({
      privateKeyPath,
      anyFileOption: [
        options.manifestBodyFile,
        options.signatureFile,
        options.certificateChainFile,
      ].some((file) => file !== undefined),
      projectRoot,
      expoConfig: yield* readExpoConfig(projectRoot),
      serverBaseUrl: yield* configStore.getBaseUrl,
    }).pipe(Effect.mapError((error) => promoteError(error.message)));

    const api = yield* apiClient;
    const source = yield* api.updates
      .get({ params: { id: options.updateId } })
      .pipe(
        Effect.mapError(
          wrapUnlessAuthError((cause) =>
            promoteError(`Failed to read update ${options.updateId}: ${formatCause(cause)}`),
          ),
        ),
      );
    if (codeSigning === null || source.manifestBody === null) {
      return yield* promoteError(
        `Update ${options.updateId} has no signed manifest to sign again. Promote it without --private-key-path.`,
      );
    }
    return yield* resignManifest({
      manifestBody: source.manifestBody,
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      codeSigning,
    }).pipe(Effect.mapError((error) => promoteError(error.message)));
  });

/**
 * An older server stores a signed copy under an id of its own, so the bundle URL
 * inside the manifest leads nowhere. Only the source's own id works there.
 */
const assertServerKeepsManifestId = (signedPayload: SignedPayload, sourceUpdateId: string) => {
  const manifest = safeJsonParse(signedPayload.manifestBody);
  return isRecord(manifest) && manifest["id"] === sourceUpdateId
    ? Effect.void
    : requireServerFeature({
        feature: "signedUpdateIds",
        refusal:
          "This server would store the signed update under another id than its manifest, and no device could download it. Nothing was promoted.",
        makeError: promoteError,
      });
};

export const runUpdatePromote = (
  options: RunUpdatePromoteOptions,
): Effect.Effect<
  UpdatePromoteResult,
  AuthRequiredError | ProjectNotLinkedError | UpdatePromoteError,
  ApiClientService | CliRuntime | ConfigStore | FileSystem.FileSystem | HttpClient.HttpClient
> =>
  Effect.gen(function* () {
    const api = yield* apiClient;
    const signedPayload =
      options.privateKeyPath === undefined
        ? yield* loadOptionalSignedPayload({
            files: {
              manifestBodyFile: options.manifestBodyFile,
              signatureFile: options.signatureFile,
              certificateChainFile: options.certificateChainFile,
            },
            label: "Signed promote",
            makeError: promoteError,
          })
        : yield* signSourceAgain(options, options.privateKeyPath);
    if (signedPayload !== null) {
      yield* assertServerKeepsManifestId(signedPayload, options.updateId);
    }

    const result = yield* api.updates
      .republish({
        payload: {
          sourceUpdateId: options.updateId,
          destinationChannel: options.channel,
          ...(signedPayload
            ? {
                signedUpdates: [
                  {
                    sourceUpdateId: options.updateId,
                    manifestBody: signedPayload.manifestBody,
                    signature: signedPayload.signature,
                    certificateChain: signedPayload.certificateChain,
                  },
                ],
              }
            : {}),
        },
      })
      .pipe(
        noteIfInterrupted(`the promoted update on channel "${options.channel}"`),
        Effect.mapError(
          wrapUnlessAuthError((cause) =>
            promoteError(`Failed to promote update: ${formatCause(cause)}`),
          ),
        ),
      );

    const [promotedUpdate] = result.updates;
    if (!promotedUpdate) {
      return yield* promoteError("Promote completed without returning a promoted update.");
    }

    return {
      sourceUpdateId: options.updateId,
      channel: options.channel,
      updateId: promotedUpdate.id,
    } as const satisfies UpdatePromoteResult;
  });
