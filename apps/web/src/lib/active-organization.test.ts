// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";

import { activateOrganization, subscribeToOrganizationChange } from "./active-organization";

const { authClientModule, setActive } = vi.hoisted(() => ({
  authClientModule: "./auth-client",
  setActive: vi.fn<() => Promise<unknown>>(),
}));

vi.mock(authClientModule, async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authClient: { organization: { setActive } },
}));

const SESSION_KEY = ["auth", "session"];

const tabOn = (activeOrganizationId: string | null) => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(SESSION_KEY, { session: { activeOrganizationId } });
  return queryClient;
};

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

const orgChanged = (organizationId: string | null) => ({ type: "org-changed", organizationId });

/** Anything sent before this has arrived once the probe has. */
const settle = async (channel: BroadcastChannel) => {
  const probe = new BroadcastChannel("better-update-auth");
  const { promise, resolve } = Promise.withResolvers<unknown>();
  probe.addEventListener("message", resolve);
  // eslint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel takes no targetOrigin
  channel.postMessage("probe");
  await promise;
  probe.close();
};

describe(activateOrganization, () => {
  it("records the organization and tells the other tabs, but not its own", async () => {
    setActive.mockResolvedValue({ data: {}, error: null });
    const assign = vi.fn<(url: string) => void>();
    vi.stubGlobal("location", { assign });
    const queryClient = tabOn("org-a");
    onTestFinished(subscribeToOrganizationChange(tabOn("org-a"), "org-a"));
    const { channel, heard } = openOtherTab();

    await activateOrganization(queryClient, "org-b");

    expect(queryClient.getQueryData(SESSION_KEY)).toStrictEqual({
      session: { activeOrganizationId: "org-b" },
    });
    await vi.waitFor(() => {
      expect(heard).toHaveBeenCalledWith(orgChanged("org-b"));
    });
    await settle(channel);
    expect(assign).not.toHaveBeenCalled();
  });

  it("changes and announces nothing when the server refuses", async () => {
    setActive.mockResolvedValue({ data: null, error: { status: 403, message: "Not a member" } });
    const queryClient = tabOn("org-a");
    const { channel, heard } = openOtherTab();

    await expect(activateOrganization(queryClient, "org-b")).rejects.toThrow("Not a member");

    expect(queryClient.getQueryData(SESSION_KEY)).toStrictEqual({
      session: { activeOrganizationId: "org-a" },
    });
    await settle(channel);
    expect(heard).not.toHaveBeenCalled();
  });
});

describe(subscribeToOrganizationChange, () => {
  it.each([
    { session: "org-a", message: orgChanged("org-b"), reloads: true },
    { session: "org-a", message: orgChanged(null), reloads: true },
    { session: "org-a", message: orgChanged("org-a"), reloads: false },
    { session: "org-a", message: "signout", reloads: false },
    // An idle tab, whose session is no longer cached.
    { session: undefined, message: orgChanged("org-b"), reloads: true },
    { session: undefined, message: orgChanged(null), reloads: true },
    { session: undefined, message: orgChanged("org-a"), reloads: false },
    // The session names no organization, while the console shows the first one.
    { session: null, message: orgChanged(null), reloads: true },
    // This tab's own switch, on its way to the screen.
    { session: "org-b", message: orgChanged("org-a"), reloads: true },
  ])("showing org-a with session $session, $message", async ({ session, message, reloads }) => {
    const assign = vi.fn<(url: string) => void>();
    vi.stubGlobal("location", { assign });
    const queryClient = session === undefined ? new QueryClient() : tabOn(session);
    onTestFinished(subscribeToOrganizationChange(queryClient, "org-a"));
    const { channel } = openOtherTab();

    // eslint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel takes no targetOrigin
    channel.postMessage(message);
    await settle(channel);

    expect(assign.mock.calls).toStrictEqual(reloads ? [["/projects"]] : []);
  });
});
