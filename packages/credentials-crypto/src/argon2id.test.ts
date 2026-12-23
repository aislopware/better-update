/// <reference types="vitest/globals" />

import { toHex } from "@better-update/encoding";

import { deriveArgon2id as deriveNative } from "./argon2id.native";
import { deriveArgon2id as deriveNoble } from "./argon2id.noble";
import { openAccountKey, openIdentity } from "./index";

import type { AccountKeyEnvelope, IdentityFile } from "./index";

// Produced with @noble/hashes 2.4.0. Never regenerate: released CLIs and stored escrows depend on it.
const passphrase = "correct horse battery staple";
const salt = Uint8Array.from({ length: 16 }, (_, index) => index);

const vectors = [
  {
    label: "256 KiB",
    input: passphrase,
    params: { time: 1, memory: 256, parallelism: 1 },
    digest: "8b34e4a5888ab048e962c074a314d5454f4f25bd88abe8e3d021388672c1d1a4",
  },
  {
    label: "256 KiB, non-ASCII passphrase",
    input: "mật khẩu \u{1F511}",
    params: { time: 1, memory: 256, parallelism: 1 },
    digest: "e3b395824abf7cead555f1d3f166cc867dce503bc104f133cb6a69aa12aafa9d",
  },
  {
    label: "64 MiB",
    input: passphrase,
    params: { time: 3, memory: 65_536, parallelism: 1 },
    digest: "0d1a3c6523c8f06e4e0af9c515aa5b5448cfebd6838f2d52c3d8b6ef8ddc3c2e",
  },
  {
    label: "128 MiB",
    input: passphrase,
    params: { time: 3, memory: 131_072, parallelism: 1 },
    digest: "04bcda12921de9eb356711dc2c45129dc5f56b330f232cbbb683f5dd83a0736c",
  },
];

const identityFile: IdentityFile = {
  version: 1,
  publicKey: "age16twd38le02f6uprdd5p8pg3mjkvjsgy8cwf0gvardxd93nrfk3mq646x5y",
  fingerprint: "SHA256:suveol1hCj0wtuHhY+kZxPjGwHjNYfBonPQxgDLJ2Zc",
  kdf: "argon2id",
  kdfParams: { time: 3, memory: 65_536, parallelism: 1 },
  salt: "SiKrBwCAhurZzYoeuyGGJA==",
  cipher: "xchacha20poly1305",
  ct: "KATYD2lISL4aAVCM+6MzSYWr53ocUdY+QmNZve33uVsujX6qaD+R4IYdktJeyJdZzNZdRLnosZY4vR8zg3WYnQ43S9N70r/jQ7+An9J0FeY0wgElOqBG97y6cXya1KQNDCTbkkuFbyDqHfuuG1k/Dg9T",
};

const accountEnvelope: AccountKeyEnvelope = {
  version: 1,
  agePublicKey: "age1ql3l0fh0xckt3rt9jvk3p9z2sfj6lj2ps2a2yez87gsplra5m35qp59jeu",
  ed25519PublicKey: "ilwA8WVLTe5Qmxcszac6YmG4SU4dTr7R3zdWP7HEGlo=",
  fingerprint: "SHA256:/3kdOFKFgavc6cdrvB9rpP/8PIhg3XvT3On7jZlNuSU",
  kdf: "argon2id",
  kdfParams: { time: 3, memory: 131_072, parallelism: 1 },
  salt: "pcnoA64HoNx32iyn6h/bpw==",
  cipher: "xchacha20poly1305",
  ct: "lrtlRT64oC0SdOOmABLFC5QyeAJZRTcJazZWrJOPSkPAY2n2fHKfAe4rwz/1Eoz1sbUyqYS44d+EoHEo85OR5Hc0V4G/Q5oG/E2hQNu7f1sabaT2hCGzlGt/19iLfMTtmkxACHcvz3j/6wpqy/+VD1dWpf5Vn1kugUdPp4EoxiZSi39+VO3j7u0b1Jcg+ALfc2f/8F1zVAzLqB6vZDjZyHhivLIQK9KYqP4PZVPs0UcgHadHNUicSPlkJIWSC6NGnQz2ZwGPwE3S",
};

describe.each([
  { engine: "native", derive: deriveNative },
  { engine: "noble", derive: deriveNoble },
])("$engine Argon2id", ({ derive }) => {
  it.each(vectors)(
    "derives the pinned key at $label",
    ({ input, params, digest }) => {
      expect(toHex(derive(input, salt, params, 32))).toBe(digest);
    },
    60_000,
  );

  it("rejects more than 1 GiB of memory", () => {
    expect(() =>
      derive(passphrase, salt, { time: 1, memory: 2_097_152, parallelism: 1 }, 32),
    ).toThrow(RangeError);
  });
});

describe("envelopes sealed at the default cost", () => {
  it("opens an identity file", async () => {
    await expect(openIdentity({ file: identityFile, passphrase })).resolves.toMatchObject({
      publicKey: identityFile.publicKey,
      fingerprint: identityFile.fingerprint,
    });
  }, 60_000);

  it("opens an account escrow", async () => {
    await expect(openAccountKey({ envelope: accountEnvelope, passphrase })).resolves.toMatchObject({
      agePublicKey: accountEnvelope.agePublicKey,
      ed25519PublicKey: accountEnvelope.ed25519PublicKey,
      fingerprint: accountEnvelope.fingerprint,
    });
  }, 60_000);
});
