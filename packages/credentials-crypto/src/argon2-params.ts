/** Argon2id cost parameters for sealing a private key at rest. `memory` is in KiB. */
export interface Argon2Params {
  time: number;
  memory: number;
  parallelism: number;
}
