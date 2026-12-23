import { toHex } from "@better-update/encoding";
import { it } from "@effect/vitest";
import { Effect } from "effect";

import { CryptoServiceLive } from "../cloudflare/crypto-service";
import { aptSigningKey } from "./apt-signing";

const signingKey = (projectId: string) =>
  aptSigningKey({ secret: "example-apt-signing-secret-of-32-chars", projectId }).pipe(
    Effect.provide(CryptoServiceLive),
  );

describe(aptSigningKey, () => {
  // Computed once with node:crypto. Another value means that every repository has changed
  // its signing key, and `apt update` then fails on every machine that trusts the old one.
  it.effect("derives the same key from a secret and a project id forever", () =>
    Effect.gen(function* () {
      const key = yield* signingKey("project-1");
      expect(key.fingerprint).toBe("863B43A179A3E4890E9ED5B7E9F96C3E024C15CB");
      expect(toHex(key.publicKey)).toContain(
        "3864acd6b34432525a2e52d20eeea2725db5137cb9bb24c42270705ba35b024a",
      );
    }),
  );

  it.effect("gives each project a key of its own", () =>
    Effect.gen(function* () {
      const [one, two] = [yield* signingKey("project-1"), yield* signingKey("project-2")];
      expect(one.fingerprint).not.toBe(two.fingerprint);
    }),
  );
});
