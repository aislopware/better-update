import { fromBase64, toBase64 } from "@better-update/encoding";

import { supportsNativeBase64 } from "./browser-support";

// In-session cache for the unlocked env-vault key. sessionStorage ONLY — it is
// cleared when the tab closes and is never written to disk (unlike localStorage),
// so the raw vault key never outlives the browsing session, nor the login it was
// unlocked under: see claimEnvVaultSession. Keyed per org. The independent
// vault.<host> origin isolates this storage from the main app origin.

interface CachedVault {
  readonly vaultKeyB64: string;
  readonly envVaultVersion: number;
}

export interface UnlockedEnvVault {
  readonly vaultKey: Uint8Array;
  readonly envVaultVersion: number;
}

/** Every env-vault entry of this tab: the keys, and the step-up mark in ./step-up. */
export const ENV_VAULT_STORAGE_PREFIX = "bu.env-vault.";

// Outside the prefix, so locking the vault does not forget whose tab this is.
const OWNER_KEY = "bu.env-vault-owner";

const storageKey = (orgId: string) => `${ENV_VAULT_STORAGE_PREFIX}${orgId}`;

// Dropping the entries is not enough: a mounted page holds the key in React state.
const lockListeners = new Set<() => void>();

const isCachedVault = (value: unknown): value is CachedVault =>
  typeof value === "object" &&
  value !== null &&
  "vaultKeyB64" in value &&
  typeof value.vaultKeyB64 === "string" &&
  "envVaultVersion" in value &&
  typeof value.envVaultVersion === "number";

// These run only in the browser (the env-vault routes are client-only, ssr:false),
// so sessionStorage is always present — no SSR guard needed.

export const cacheEnvVaultKey = (orgId: string, vault: UnlockedEnvVault): void => {
  const payload: CachedVault = {
    vaultKeyB64: toBase64(vault.vaultKey),
    envVaultVersion: vault.envVaultVersion,
  };
  globalThis.sessionStorage.setItem(storageKey(orgId), JSON.stringify(payload));
};

export const readCachedEnvVaultKey = (orgId: string): UnlockedEnvVault | null => {
  // This runs while the page renders, so a browser that cannot decode the key has
  // to see a locked vault, whose unlock then says why.
  if (!supportsNativeBase64()) {
    return null;
  }
  const raw = globalThis.sessionStorage.getItem(storageKey(orgId));
  if (raw === null) {
    return null;
  }
  const parsed: unknown = JSON.parse(raw);
  if (!isCachedVault(parsed)) {
    return null;
  }
  return { vaultKey: fromBase64(parsed.vaultKeyB64), envVaultVersion: parsed.envVaultVersion };
};

export const clearEnvVaultKey = (orgId: string): void => {
  globalThis.sessionStorage.removeItem(storageKey(orgId));
};

/** Run `listener` whenever the whole vault session is cleared. Returns the unsubscribe. */
export const onEnvVaultSessionCleared = (listener: () => void): (() => void) => {
  lockListeners.add(listener);
  return () => {
    lockListeners.delete(listener);
  };
};

/** Lock every vault of this tab and forget the step-up. Signing out runs this. */
export const clearEnvVaultSession = (): void => {
  const { sessionStorage } = globalThis;
  Object.keys(sessionStorage)
    .filter((key) => key.startsWith(ENV_VAULT_STORAGE_PREFIX))
    .forEach((key) => {
      sessionStorage.removeItem(key);
    });
  lockListeners.forEach((listener) => {
    listener();
  });
};

/**
 * Tie the unlocked vaults of this tab to one login session, and drop those of
 * any other. A session can end without `logout()` running here: it expires, or
 * the user signs out on the dashboard, whose broadcast stops at its own origin.
 */
export const claimEnvVaultSession = (sessionId: string): void => {
  if (globalThis.sessionStorage.getItem(OWNER_KEY) === sessionId) {
    return;
  }
  clearEnvVaultSession();
  globalThis.sessionStorage.setItem(OWNER_KEY, sessionId);
};
