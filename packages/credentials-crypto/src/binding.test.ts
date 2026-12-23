/// <reference types="vitest/globals" />
import { fromBase64, toBase64, toHex } from "@better-update/encoding";

import { deriveArgon2id as deriveNative } from "./argon2id.native";
import { deriveArgon2id as deriveNoble } from "./argon2id.noble";
import {
  ACCOUNT_ARGON2_PARAMS,
  DEFAULT_ARGON2_PARAMS,
  aeadEncrypt,
  encodeAad,
  generateAccountKey,
  generateDek,
  generateIdentity,
  generateVaultKey,
  openAccountKey,
  openCredential,
  openEnvValue,
  openIdentity,
  SCHEMA_VERSION,
  sealAccountKey,
  sealCredential,
  sealEnvValue,
  sealIdentity,
  unwrapDek,
  wrapDek,
} from "./index";

const cheap = { time: 1, memory: 64, parallelism: 1 };
const flip = (bytes: Uint8Array, bit: number): Uint8Array =>
  // eslint-disable-next-line eslint-js/no-bitwise -- a single-bit corruption is the point
  bytes.map((byte, index) => (index === Math.floor(bit / 8) ? byte ^ (1 << (bit % 8)) : byte));

describe("credential blob binding", () => {
  const binding = {
    schemaVersion: SCHEMA_VERSION,
    orgId: "org_1",
    credentialId: "cred_1",
    credentialType: "ascApiKey",
  };
  const dek = generateDek();
  const ciphertext = sealCredential({
    dek,
    payload: { ...binding, metadata: {}, secret: { pem: "x" } },
  });

  it.each([
    { orgId: "org_2" },
    { credentialId: "cred_2" },
    { credentialType: "envVarValue" },
    { schemaVersion: SCHEMA_VERSION + 1 },
  ])("does not open for %j", (other) => {
    expect(() => openCredential({ dek, ciphertext, expect: { ...binding, ...other } })).toThrow(
      Error,
    );
  });

  it("is not interchangeable with a DEK wrap sealed under the same key", () => {
    const forged = aeadEncrypt(
      dek,
      new TextEncoder().encode("{}"),
      encodeAad("better-update/dek", ["org_1", "cred_1", "ascApiKey", SCHEMA_VERSION]),
    );
    expect(() => openCredential({ dek, ciphertext: forged, expect: binding })).toThrow(Error);
  });
});

describe("DEK wrap", () => {
  it("fails on every flipped bit and every truncation", () => {
    const vaultKey = generateVaultKey();
    const binding = {
      orgId: "org_1",
      credentialId: "cred_1",
      vaultVersion: 1,
      vaultKind: "env",
    } as const;
    const wrapped = wrapDek({ dek: generateDek(), vaultKey, binding });
    const broken = [
      ...Array.from({ length: wrapped.length * 8 }, (_, bit) => flip(wrapped, bit)),
      ...Array.from({ length: wrapped.length }, (_, end) => wrapped.slice(0, end)),
    ];
    const opened = broken.filter((wrappedDek) => {
      try {
        unwrapDek({ wrappedDek, vaultKey, binding });
        return true;
      } catch {
        return false;
      }
    });
    expect(opened).toHaveLength(0);
  });
});

describe("env value metadata", () => {
  it("returns the sealed key and environment, not a default", () => {
    const vaultKey = generateVaultKey();
    const sealed = sealEnvValue({
      vaultKey,
      vaultVersion: 1,
      vaultKind: "env",
      orgId: "org_1",
      key: "API_URL",
      environment: "preview",
      value: "x",
    });
    expect(
      openEnvValue({ ...sealed, vaultKey, orgId: "org_1", credentialId: sealed.id }),
    ).toStrictEqual({ value: "x", key: "API_URL", environment: "preview" });
  });
});

describe("passphrase envelopes", () => {
  it("never seal below the published Argon2id cost by default", () => {
    expect(DEFAULT_ARGON2_PARAMS).toStrictEqual({ time: 3, memory: 65_536, parallelism: 1 });
    expect(ACCOUNT_ARGON2_PARAMS).toStrictEqual({ time: 3, memory: 131_072, parallelism: 1 });
  });

  it("use a fresh 16-byte salt and the requested cost", async () => {
    const { privateKey } = await generateIdentity();
    const material = await generateAccountKey();
    const args = { passphrase: "p", kdfParams: cheap };
    const envelopes = [
      await sealIdentity({ privateKey, ...args }),
      await sealIdentity({ privateKey, ...args }),
      sealAccountKey({ material, ...args }),
      sealAccountKey({ material, ...args }),
    ];
    expect(new Set(envelopes.map((envelope) => envelope.salt)).size).toBe(4);
    for (const envelope of envelopes) {
      expect(fromBase64(envelope.salt)).toHaveLength(16);
      expect(envelope.kdfParams).toStrictEqual(cheap);
    }
  });

  it("seal an account key at the default cost when none is given", async () => {
    const material = await generateAccountKey();
    const envelope = sealAccountKey({ material, passphrase: "p" });
    expect(envelope.kdfParams).toStrictEqual(ACCOUNT_ARGON2_PARAMS);
  }, 60_000);

  it("fail on a flipped bit in any salt or ciphertext byte", async () => {
    const { privateKey } = await generateIdentity();
    const file = await sealIdentity({ privateKey, passphrase: "p", kdfParams: cheap });
    const envelope = sealAccountKey({
      material: await generateAccountKey(),
      passphrase: "p",
      kdfParams: cheap,
    });
    const damaged = <Sealed extends { readonly salt: string; readonly ct: string }>(
      sealed: Sealed,
      field: "salt" | "ct",
      index: number,
    ): Sealed => ({
      ...sealed,
      [field]: toBase64(flip(fromBase64(sealed[field]), index * 8)),
    });
    const fields = ["salt", "ct"] as const;
    const attempts = [
      ...fields.flatMap((field) =>
        Array.from(fromBase64(file[field]), async (_byte, index) =>
          openIdentity({ file: damaged(file, field, index), passphrase: "p" }),
        ),
      ),
      ...fields.flatMap((field) =>
        Array.from(fromBase64(envelope[field]), async (_byte, index) =>
          openAccountKey({ envelope: damaged(envelope, field, index), passphrase: "p" }),
        ),
      ),
    ];
    const settled = await Promise.allSettled(attempts);
    expect(settled.filter((result) => result.status === "fulfilled")).toHaveLength(0);
  });

  it("derive the same key natively and in JavaScript for several lanes", () => {
    const salt = new Uint8Array(16).fill(9);
    const params = { time: 2, memory: 128, parallelism: 4 };
    const key = toHex(deriveNative("p", salt, params, 32));
    expect(key).toBe(toHex(deriveNoble("p", salt, params, 32)));
    expect(key).not.toBe(toHex(deriveNative("p", salt, { ...params, parallelism: 1 }, 32)));
  });
});
