/// <reference types="vitest/globals" />

import { fromBase64, toBase64 } from "@better-update/encoding";

import { compatFixture } from "./compat-fixture";
import { openAccountKey, openIdentity, unwrapDek, unwrapVaultKey } from "./index";

const { passphrase } = compatFixture;

describe("data stored by older crypto versions", () => {
  it.each(["x25519", "hybrid"] as const)(
    "opens an %s identity and its vault key wrap",
    async (kind) => {
      const { privateKey, file, wrappedVaultKey } = compatFixture[kind];
      await expect(openIdentity({ file, passphrase })).resolves.toStrictEqual({
        privateKey,
        publicKey: file.publicKey,
        fingerprint: file.fingerprint,
      });
      const vaultKey = await unwrapVaultKey({ wrapped: fromBase64(wrappedVaultKey), privateKey });
      expect(toBase64(vaultKey)).toBe(compatFixture.vaultKey);
    },
  );

  it("opens an account escrow envelope", async () => {
    const { envelope, material } = compatFixture.account;
    await expect(openAccountKey({ envelope, passphrase })).resolves.toStrictEqual(material);
  });

  it.each(["credentials", "env"] as const)("unwraps a DEK of the %s vault", (vaultKind) => {
    const dek = unwrapDek({
      wrappedDek: fromBase64(compatFixture.wrappedDek[vaultKind]),
      vaultKey: fromBase64(compatFixture.vaultKey),
      binding: { ...compatFixture.binding, vaultKind },
    });
    expect(toBase64(dek)).toBe(compatFixture.dek);
  });
});
