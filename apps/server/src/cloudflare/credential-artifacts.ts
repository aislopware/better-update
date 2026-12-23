import { Context, Effect, Layer } from "effect";

import { NotFound } from "../errors";
import { cloudflareEnv } from "./context";
import { r2DeleteKeys, r2Operation } from "./r2-live";

export interface CredentialArtifactsService {
  readonly get: (r2Key: string, label: string) => Effect.Effect<Uint8Array, NotFound>;
  readonly put: (r2Key: string, bytes: Uint8Array) => Effect.Effect<void>;
  readonly delete: (r2Key: string) => Effect.Effect<void>;
  readonly deleteObjects: (params: { readonly keys: readonly string[] }) => Effect.Effect<void>;
  readonly listObjects: (params: { readonly prefix: string }) => Effect.Effect<{
    readonly objects: readonly { readonly key: string }[];
    readonly truncated: boolean;
  }>;
}

export class CredentialArtifacts extends Context.Service<
  CredentialArtifacts,
  CredentialArtifactsService
>()("api/CredentialArtifacts") {}

export const CredentialArtifactsLive = Layer.succeed(CredentialArtifacts, {
  get: (r2Key, label) =>
    Effect.gen(function* () {
      const env = yield* cloudflareEnv;
      // An R2 body can be read only once, so a retry must fetch the object again.
      const bytes = yield* r2Operation(async () => {
        const blob = await env.CREDENTIAL_ARTIFACTS.get(r2Key);
        return blob === null ? null : new Uint8Array(await blob.arrayBuffer());
      });
      if (bytes === null) {
        return yield* new NotFound({ message: `${label} artifact missing in object storage` });
      }
      return bytes;
    }),
  put: (r2Key, bytes) =>
    Effect.gen(function* () {
      const env = yield* cloudflareEnv;
      yield* r2Operation(async () => env.CREDENTIAL_ARTIFACTS.put(r2Key, bytes));
    }),
  delete: (r2Key) =>
    Effect.gen(function* () {
      const env = yield* cloudflareEnv;
      yield* r2Operation(async () => env.CREDENTIAL_ARTIFACTS.delete(r2Key));
    }),
  deleteObjects: ({ keys }) =>
    Effect.gen(function* () {
      const env = yield* cloudflareEnv;
      yield* r2DeleteKeys(env.CREDENTIAL_ARTIFACTS, keys);
    }),
  listObjects: ({ prefix }) =>
    Effect.gen(function* () {
      const env = yield* cloudflareEnv;
      return yield* r2Operation(async () => env.CREDENTIAL_ARTIFACTS.list({ prefix }));
    }),
});
