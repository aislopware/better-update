import { generateVaultKey } from "@better-update/credentials-crypto";
import { toBase64, toHex } from "@better-update/encoding";
import { it } from "@effect/vitest";
import { Effect, Result } from "effect";

import { openFromDownload, sealForUpload } from "./credential-cipher";

import type { VaultSession } from "./credential-cipher";

const vaultKey = generateVaultKey();
const session = (kind: VaultSession["vaultKind"], vaultVersion = 2): VaultSession => ({
  orgId: "org_1",
  vault: { vaultKey, vaultVersion, keyId: "key_1" },
  vaultKind: kind,
});
const seal = (from: VaultSession) =>
  sealForUpload({
    session: from,
    credentialType: "ascApiKey",
    metadata: { keyId: "ABC" },
    secret: { pem: "SECRET" },
  });
const open = (to: VaultSession, downloaded: Effect.Success<ReturnType<typeof seal>>) =>
  Effect.result(
    openFromDownload({ session: to, credentialType: "ascApiKey", downloaded: { ...downloaded } }),
  );

describe("the vault a credential is bound to", () => {
  it.effect("does not open under the other vault, even with the same key", () =>
    Effect.gen(function* () {
      const env = yield* seal(session("env"));
      const credentials = yield* seal(session("credentials"));
      expect(Result.isSuccess(yield* open(session("env"), env))).toBe(true);
      expect(Result.isFailure(yield* open(session("credentials"), env))).toBe(true);
      expect(Result.isFailure(yield* open(session("env"), credentials))).toBe(true);
    }),
  );

  it.effect("checks the version the row names, not the open vault's", () =>
    Effect.gen(function* () {
      const sealed = yield* seal(session("env", 2));
      expect(Result.isSuccess(yield* open(session("env", 3), sealed))).toBe(true);
      const relabelled = { ...sealed, vaultVersion: 3 };
      expect(Result.isFailure(yield* open(session("env", 3), relabelled))).toBe(true);
    }),
  );

  it.effect("never puts the vault key or the secret in the error", () =>
    Effect.gen(function* () {
      const sealed = yield* seal(session("env"));
      const broken = [
        { ...sealed, ciphertext: `AAAA${sealed.ciphertext.slice(4)}` },
        { ...sealed, wrappedDek: `AAAA${sealed.wrappedDek.slice(4)}` },
        { ...sealed, ciphertext: "not base64 %" },
      ];
      for (const downloaded of broken) {
        const text = JSON.stringify(yield* open(session("env"), downloaded));
        expect(text).toContain("IdentityError");
        for (const secret of ["SECRET", toHex(vaultKey), toBase64(vaultKey)]) {
          expect(text).not.toContain(secret);
        }
      }
    }),
  );
});
