import type { QueryClient } from "@tanstack/react-query";

import { listenToOtherTabs, postToOtherTabs } from "./auth-channel";
import { authClient, rejectOnAuthClientError } from "./auth-client";
import { clearEnvVaultSession } from "./env-vault/cache";

const SIGNOUT_MESSAGE = "signout";

const LOGIN_PATH = "/auth/login";

const goToLogin = (redirectTo?: string): void => {
  globalThis.location.assign(
    redirectTo === undefined
      ? LOGIN_PATH
      : `${LOGIN_PATH}?${new URLSearchParams({ redirectTo }).toString()}`,
  );
};

const clearLocalSession = (queryClient: QueryClient): void => {
  clearEnvVaultSession();
  queryClient.removeQueries({ queryKey: ["auth"] });
};

/**
 * End the session, then go to the login page. Rejects when the server did not
 * end it: the cookie still works, so nothing may claim that the user is out.
 *
 * `redirectTo` is where the next sign-in lands, for "sign in again" prompts.
 */
export const logout = async (queryClient: QueryClient, redirectTo?: string): Promise<void> => {
  // Before the request, so that a failed one cannot leave the vault key behind.
  clearEnvVaultSession();
  await rejectOnAuthClientError(authClient.signOut(), "Failed to sign out");
  clearLocalSession(queryClient);
  postToOtherTabs(SIGNOUT_MESSAGE);
  goToLogin(redirectTo);
};

export const subscribeToSignoutBroadcast = (queryClient: QueryClient): (() => void) =>
  listenToOtherTabs((message) => {
    if (message === SIGNOUT_MESSAGE) {
      clearLocalSession(queryClient);
      goToLogin();
    }
  });
