import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { NotFound } from "../errors";
import { provideCloudflareEnv } from "./context";
import { CredentialArtifacts, CredentialArtifactsLive } from "./credential-artifacts";

/** An R2 body can be consumed once: a second read of the same object always fails. */
const oneShotObject = (read: () => Promise<ArrayBuffer>) => {
  const state = { used: false };
  return {
    arrayBuffer: async () => {
      if (state.used) {
        throw new TypeError("Body has already been used");
      }
      state.used = true;
      return read();
    },
  };
};

const getArtifact = (get: (key: string) => Promise<unknown>) =>
  provideCloudflareEnv(
    CredentialArtifacts.use((artifacts) =>
      artifacts.get("credentials/example", "Certificate"),
    ).pipe(Effect.provide(CredentialArtifactsLive)),
    {
      CREDENTIAL_ARTIFACTS: { get },
      DB: { withSession: () => ({}) },
    } as unknown as Env,
  );

describe("CredentialArtifacts.get", () => {
  it.effect("fetches the object again when its body fails part way", () =>
    Effect.gen(function* () {
      const objects = [
        oneShotObject(async () => {
          throw new Error("connection lost");
        }),
        oneShotObject(async () => new Uint8Array([1, 2, 3]).buffer),
      ];
      const fiber = yield* Effect.forkChild(getArtifact(async () => objects.shift()));
      yield* TestClock.adjust("500 millis");
      expect(yield* Fiber.join(fiber)).toStrictEqual(new Uint8Array([1, 2, 3]));
    }),
  );

  it.effect("fails with NotFound when the object is missing", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(getArtifact(async () => null));
      expect(error).toBeInstanceOf(NotFound);
      expect(error.message).toBe("Certificate artifact missing in object storage");
    }),
  );
});
