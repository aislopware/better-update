// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";

import { cacheEnvVaultKey, readCachedEnvVaultKey } from "./env-vault/cache";
import { logout, subscribeToSignoutBroadcast } from "./logout";

const { authClientModule, signOut } = vi.hoisted(() => ({
  authClientModule: "./auth-client",
  signOut: vi.fn<() => Promise<unknown>>(),
}));

vi.mock(authClientModule, async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authClient: { signOut },
}));

const SESSION_KEY = ["auth", "session"];
const VAULT = { vaultKey: new Uint8Array([1, 2, 3]), envVaultVersion: 1 };

const signedInTab = () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(SESSION_KEY, { user: { id: "user-1" } });
  cacheEnvVaultKey("org-1", VAULT);
  const assign = vi.fn<(url: string) => void>();
  vi.stubGlobal("location", { assign });
  return { queryClient, assign };
};

/** Another tab: it hears this one, and this one hears it. */
const openOtherTab = () => {
  const channel = new BroadcastChannel("better-update-auth");
  const heard = vi.fn<(data: unknown) => void>();
  channel.addEventListener("message", (event: MessageEvent<unknown>) => {
    heard(event.data);
  });
  onTestFinished(() => {
    channel.close();
  });
  return { channel, heard };
};

describe(logout, () => {
  it("clears the session, tells the other tabs and goes to the login page once", async () => {
    signOut.mockResolvedValue({ data: { success: true }, error: null });
    const { queryClient, assign } = signedInTab();
    const { heard } = openOtherTab();
    onTestFinished(subscribeToSignoutBroadcast(queryClient));

    await logout(queryClient, "/account/sessions?page=2");

    expect(queryClient.getQueryData(SESSION_KEY)).toBeUndefined();
    expect(readCachedEnvVaultKey("org-1")).toBeNull();
    await vi.waitFor(() => {
      expect(heard).toHaveBeenCalledWith("signout");
    });
    // This tab does not react to its own message, which would lose the way back.
    expect(assign.mock.calls).toStrictEqual([
      ["/auth/login?redirectTo=%2Faccount%2Fsessions%3Fpage%3D2"],
    ]);
  });

  it("reports a sign-out the server refused, and still locks the vault", async () => {
    signOut.mockResolvedValue({ data: null, error: { status: 503 } });
    const { queryClient, assign } = signedInTab();
    const { heard } = openOtherTab();

    await expect(logout(queryClient)).rejects.toThrow("Failed to sign out");

    expect(readCachedEnvVaultKey("org-1")).toBeNull();
    expect(queryClient.getQueryData(SESSION_KEY)).toBeDefined();
    expect(assign).not.toHaveBeenCalled();
    // Anything the first tab had sent would arrive before this.
    const probe = new BroadcastChannel("better-update-auth");
    // eslint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel takes no targetOrigin
    probe.postMessage("probe");
    await vi.waitFor(() => {
      expect(heard).toHaveBeenCalledWith("probe");
    });
    probe.close();
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

describe(subscribeToSignoutBroadcast, () => {
  it("locks the vault and leaves when another tab signs out", async () => {
    const { queryClient, assign } = signedInTab();
    onTestFinished(subscribeToSignoutBroadcast(queryClient));

    // eslint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel takes no targetOrigin
    openOtherTab().channel.postMessage("signout");

    await vi.waitFor(() => {
      expect(assign).toHaveBeenCalledWith("/auth/login");
    });
    expect(queryClient.getQueryData(SESSION_KEY)).toBeUndefined();
    expect(readCachedEnvVaultKey("org-1")).toBeNull();
  });
});
