import { isRecord, toOptional } from "@better-update/type-guards";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";

import type { QueryClient } from "@tanstack/react-query";

import {
  orgsQueryOptions,
  sessionQueryOptions,
  setCachedActiveOrganization,
} from "../queries/auth";
import { listenToOtherTabs, postToOtherTabs } from "./auth-channel";
import { authClient, rejectOnAuthClientError } from "./auth-client";

type Router = ReturnType<typeof useRouter>;

const ORG_CHANGED = "org-changed";

/** `null` when the user has no organization left. */
const announceOrganizationChange = (organizationId: string | null): void => {
  postToOtherTabs({ type: ORG_CHANGED, organizationId });
};

export const getCachedActiveOrganization = (queryClient: QueryClient): string | undefined =>
  toOptional(queryClient.getQueryData(sessionQueryOptions.queryKey)?.session.activeOrganizationId);

/** To call as soon as the session on the server names another organization. */
export const recordActiveOrganization = (
  queryClient: QueryClient,
  organizationId: string,
): void => {
  setCachedActiveOrganization(queryClient, organizationId);
  announceOrganizationChange(organizationId);
};

/**
 * Makes an organization the active one: on the server, in this tab's cached
 * session and in the other tabs. Rejects when the server refuses.
 */
export const activateOrganization = async (
  queryClient: QueryClient,
  organizationId: string,
): Promise<void> => {
  await rejectOnAuthClientError(
    authClient.organization.setActive({
      organizationId,
      fetchOptions: { disableSignal: true },
    }),
    "Failed to switch organization",
  );
  recordActiveOrganization(queryClient, organizationId);
};

/**
 * Brings the console to the active organization once it has changed.
 *
 * Session and organizations never go stale by time, so both are read again
 * before the navigation: its guards would otherwise act on the old values.
 */
export const openActiveOrganization = async (
  queryClient: QueryClient,
  router: Router,
  to: "/" | "/projects",
): Promise<void> => {
  // What an earlier visit to this organization left behind. The page still on
  // screen keeps its own data until it is replaced.
  queryClient.removeQueries({ queryKey: ["org"], type: "inactive" });
  await Promise.all([
    queryClient.refetchQueries({ queryKey: sessionQueryOptions.queryKey, type: "all" }),
    queryClient.refetchQueries({ queryKey: orgsQueryOptions.queryKey, type: "all" }),
  ]);
  // The old list misses a new organization and still has a deleted one. Without
  // it the guard asks again, and shows an error with a retry if that fails too.
  if (queryClient.getQueryState(orgsQueryOptions.queryKey)?.status === "error") {
    queryClient.removeQueries({ queryKey: orgsQueryOptions.queryKey });
  }
  // Navigate before invalidating: the current route may name a project that the
  // new organization does not have.
  await router.navigate({ to });
  await router.invalidate();
  // Nothing shows the previous organization now, so its queries go too: one that
  // ran after the change holds the new organization's data under the old key.
  const activeOrgId = getCachedActiveOrganization(queryClient);
  queryClient.removeQueries({
    queryKey: ["org"],
    predicate: ({ queryKey }) => queryKey[1] !== activeOrgId,
  });
};

/**
 * For when the active organization is gone, because the user deleted or left
 * it. The guard of the console activates another one, which tells the other
 * tabs; with none left, this has to.
 */
export const openRemainingOrganization = async (
  queryClient: QueryClient,
  router: Router,
): Promise<void> => {
  await openActiveOrganization(queryClient, router, "/projects");
  if (queryClient.getQueryData(orgsQueryOptions.queryKey)?.length === 0) {
    announceOrganizationChange(null);
  }
};

/**
 * For a new name, slug or logo. The shell and the settings page read the
 * organization from the route context, which only the guards rebuild.
 */
export const useRefreshOrganizations = (): (() => Promise<void>) => {
  const queryClient = useQueryClient();
  const router = useRouter();
  return async () => {
    await queryClient.refetchQueries({ queryKey: orgsQueryOptions.queryKey, type: "all" });
    await router.invalidate();
  };
};

/**
 * All tabs share one session, and requests carry no organization of their own.
 * A tab that still shows the previous one would write to the new one, so it
 * loads again from the start.
 *
 * It compares with what is on screen, because the cached session is dropped
 * from an idle tab after a few minutes. While it is there, it counts too: it is
 * ahead of the screen during this tab's own switch.
 */
export const subscribeToOrganizationChange = (
  queryClient: QueryClient,
  shownOrganizationId: string,
): (() => void) =>
  listenToOtherTabs((message) => {
    if (!isRecord(message) || message["type"] !== ORG_CHANGED) {
      return;
    }
    const { organizationId } = message;
    const cached = getCachedActiveOrganization(queryClient) ?? shownOrganizationId;
    if (organizationId !== shownOrganizationId || organizationId !== cached) {
      globalThis.location.assign("/projects");
    }
  });
