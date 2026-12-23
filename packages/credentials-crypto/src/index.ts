export { aeadDecrypt, aeadEncrypt, encodeAad, fingerprint, randomKey } from "./aead";
export {
  DEFAULT_ARGON2_PARAMS,
  deriveRecipient,
  generateIdentity,
  openIdentity,
  sealIdentity,
} from "./identity";
export type { Argon2Params } from "./argon2-params";
export type { Identity, IdentityFile } from "./identity";
export {
  generateDek,
  generateVaultKey,
  unwrapDek,
  unwrapVaultKey,
  wrapDek,
  wrapVaultKey,
} from "./vault";
export type { DekBinding, VaultKind } from "./vault";
export { openCredential, sealCredential, SCHEMA_VERSION } from "./credential";
export type { CredentialBinding, CredentialPayload } from "./credential";
export { openEnvValue, sealEnvValue } from "./env-value";
export type { EnvValueEnvelope, OpenedEnvValue } from "./env-value";
export {
  ACCOUNT_ARGON2_PARAMS,
  generateAccountKey,
  openAccountKey,
  sealAccountKey,
} from "./account-key";
export type { AccountKeyEnvelope, AccountKeyMaterial } from "./account-key";
