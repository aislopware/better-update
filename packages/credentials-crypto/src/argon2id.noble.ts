import { argon2id } from "@noble/hashes/argon2.js";

import type { Argon2Params } from "./argon2-params";

/** Pure-JS Argon2id, for the browser: a web worker has no `node:crypto`. */
export const deriveArgon2id = (
  passphrase: string,
  salt: Uint8Array,
  params: Argon2Params,
  length: number,
): Uint8Array => {
  /* eslint-disable id-length -- @noble/hashes argon2id requires fixed single-letter cost keys (t/m/p) */
  const options = { t: params.time, m: params.memory, p: params.parallelism, dkLen: length };
  /* eslint-enable id-length */
  return argon2id(passphrase, salt, options);
};
