import { randomBytes } from "node:crypto";

import { ed25519 } from "@noble/curves/ed25519.js";
import { blake2b } from "@noble/hashes/blake2.js";

export const TAURI_TEST_KEY_ID = Buffer.from("0102030405060708", "hex");

/**
 * An unencrypted minisign secret-key box with a valid checksum, whose header fields can
 * be wrong and whose public half can belong to another key.
 */
export const makeTauriKeyBox = (
  overrides: {
    readonly algorithm?: string;
    readonly kdf?: string;
    readonly checksum?: string;
    readonly publicKey?: Uint8Array;
  } = {},
): string => {
  const seed = randomBytes(32);
  const algorithm = Buffer.from(overrides.algorithm ?? "Ed");
  const secret = Buffer.concat([seed, overrides.publicKey ?? ed25519.getPublicKey(seed)]);
  const checksum = blake2b(Buffer.concat([algorithm, TAURI_TEST_KEY_ID, secret]), { dkLen: 32 });
  const payload = Buffer.concat([
    algorithm,
    Buffer.from(overrides.kdf ?? "\u0000\u0000", "latin1"),
    Buffer.from(overrides.checksum ?? "B2"),
    Buffer.alloc(48),
    TAURI_TEST_KEY_ID,
    secret,
    checksum,
  ]);
  return `untrusted comment: test key\n${payload.toString("base64")}\n`;
};
