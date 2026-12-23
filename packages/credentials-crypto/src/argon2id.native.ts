// eslint-disable-next-line import/no-nodejs-modules -- only the `bun` and `node` conditions of `#argon2id` resolve this file
import { argon2Sync } from "node:crypto";

import type { Argon2Params } from "./argon2-params";

/**
 * 1 GiB, the limit `@noble/hashes` applies by default. Account-escrow params come from the server and
 * are authenticated only after the KDF has run, and `argon2Sync` has no limit of its own.
 */
const MAX_MEMORY_KIB = 1_048_576;

/** Native Argon2id, several times faster than the pure-JS one and with the same output. */
export const deriveArgon2id = (
  passphrase: string,
  salt: Uint8Array,
  params: Argon2Params,
  length: number,
): Uint8Array => {
  if (params.memory > MAX_MEMORY_KIB) {
    // eslint-disable-next-line functional/no-throw-statements -- crypto leaf surfaces rejected parameters as an exception (mirrors the noble engine); callers wrap it
    throw new RangeError(`Argon2id memory ${params.memory} KiB is above ${MAX_MEMORY_KIB} KiB.`);
  }
  // Copied so that no `Buffer` leaves this module.
  return new Uint8Array(
    argon2Sync("argon2id", {
      message: passphrase,
      nonce: salt,
      parallelism: params.parallelism,
      tagLength: length,
      memory: params.memory,
      passes: params.time,
    }),
  );
};
