// @vitest-environment jsdom
// The cache lives in `sessionStorage`, which the Node runtime of the `unit`
// project does not have.
import {
  cacheEnvVaultKey,
  claimEnvVaultSession,
  clearEnvVaultKey,
  clearEnvVaultSession,
  onEnvVaultSessionCleared,
  readCachedEnvVaultKey,
} from "./cache";

const VAULT = { vaultKey: new Uint8Array([1, 2, 3]), envVaultVersion: 4 };

describe("cached env-vault key", () => {
  afterEach(() => {
    clearEnvVaultKey("org-1");
  });

  it("returns the key that was cached for the organization", () => {
    cacheEnvVaultKey("org-1", VAULT);
    expect(readCachedEnvVaultKey("org-1")).toStrictEqual(VAULT);
    expect(readCachedEnvVaultKey("org-2")).toBeNull();
  });

  it("reads as locked, without throwing, when base64 is not native", () => {
    // A tab can hold a key from a version that decoded it without the native method.
    cacheEnvVaultKey("org-1", VAULT);
    vi.stubGlobal("Uint8Array", {});
    expect(readCachedEnvVaultKey("org-1")).toBeNull();
  });
});

describe("env-vault session", () => {
  afterEach(() => {
    sessionStorage.clear();
  });

  it("clears every organization's key and the step-up, and nothing else", () => {
    cacheEnvVaultKey("org-1", VAULT);
    cacheEnvVaultKey("org-2", VAULT);
    sessionStorage.setItem("bu.env-vault.step-up-verified-at", "1");
    sessionStorage.setItem("unrelated", "kept");
    const listener = vi.fn<() => void>();
    onTestFinished(onEnvVaultSessionCleared(listener));

    clearEnvVaultSession();

    expect(Object.keys(sessionStorage)).toStrictEqual(["unrelated"]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("keeps an unlocked vault only for the login session that unlocked it", () => {
    claimEnvVaultSession("session-a");
    cacheEnvVaultKey("org-1", VAULT);

    claimEnvVaultSession("session-a");
    expect(readCachedEnvVaultKey("org-1")).toStrictEqual(VAULT);

    claimEnvVaultSession("session-b");
    expect(readCachedEnvVaultKey("org-1")).toBeNull();
  });
});
