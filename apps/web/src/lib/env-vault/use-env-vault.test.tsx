import { act, renderHook } from "@testing-library/react";

import { cacheEnvVaultKey, clearEnvVaultSession } from "./cache";
import { useEnvVault } from "./use-env-vault";

describe(useEnvVault, () => {
  it("locks a page that is still open when the user signs out", () => {
    cacheEnvVaultKey("org-1", { vaultKey: new Uint8Array([1, 2, 3]), envVaultVersion: 1 });
    const { result } = renderHook(() => useEnvVault("org-1"));
    expect(result.current.unlocked).not.toBeNull();

    act(() => {
      clearEnvVaultSession();
    });

    expect(result.current.unlocked).toBeNull();
  });
});
