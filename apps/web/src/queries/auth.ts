import { queryOptions } from "@tanstack/react-query";
import { Duration } from "effect";

import type { QueryClient } from "@tanstack/react-query";

import {
  AuthClientError,
  authClient,
  isSessionNotFreshError,
  rejectOnAuthClientError,
} from "../lib/auth-client";
import { ensureError } from "../lib/ensure-error";

const FIVE_MINUTES_MS = Duration.toMillis(Duration.minutes(5));
const ONE_MINUTE_MS = Duration.toMillis(Duration.minutes(1));
// Session + orgs are read by `_authed.tsx` / `auth.tsx` `beforeLoad`. They change only through our
// Own mutations, so they never go stale by time: login, logout and organization switch invalidate
// Or refetch them.

/* eslint-disable functional/no-try-statements, functional/no-promise-reject, functional/no-throw-statements -- queryFn throws a real Error so error screens show a readable message; better-auth can reject with undefined */

// Only an answer without an error says "signed out": the server sends 200 and
// null for that. A failed request rejects, so it is retried and never cached as null.
const loadSession = async () => {
  try {
    const { data } = await rejectOnAuthClientError(
      authClient.getSession(),
      "Failed to load session",
    );
    return data;
  } catch (error) {
    throw ensureError(error, "Failed to load session");
  }
};

const loadAccounts = async () => {
  try {
    const { data } = await rejectOnAuthClientError(
      authClient.listAccounts(),
      "Failed to load accounts",
    );
    return data ?? [];
  } catch (error) {
    throw ensureError(error, "Failed to load accounts");
  }
};

// The server lists sessions only within a day of signing in, while a session
// lasts a week: an older one is told to sign in again, not shown an empty list.
const loadSessions = async () => {
  try {
    const { data } = await rejectOnAuthClientError(
      authClient.listSessions(),
      "Failed to load sessions",
    );
    return { needsSignIn: false, sessions: data ?? [] };
  } catch (error) {
    if (isSessionNotFreshError(error)) {
      return { needsSignIn: true, sessions: [] };
    }
    throw ensureError(error, "Failed to load sessions");
  }
};

const loadOrgs = async () => {
  try {
    const { data } = await rejectOnAuthClientError(
      authClient.organization.list({ fetchOptions: { disableSignal: true } }),
      "Failed to load organizations",
    );
    return data ?? [];
  } catch (error) {
    throw ensureError(error, "Failed to load organizations");
  }
};

const loadPasskeys = async () => {
  try {
    const { data } = await rejectOnAuthClientError(
      authClient.passkey.listUserPasskeys(),
      "Failed to load passkeys",
    );
    return data ?? [];
  } catch (error) {
    // The server has no passkey routes unless WEBAUTHN_RP_ID is set.
    if (error instanceof AuthClientError && error.status === 404) {
      return [];
    }
    throw ensureError(error, "Failed to load passkeys");
  }
};
/* eslint-enable functional/no-try-statements, functional/no-promise-reject, functional/no-throw-statements */

/** One of the caller's registered WebAuthn passkeys (the env-vault step-up factor). */
export type UserPasskey = Awaited<ReturnType<typeof loadPasskeys>>[number];

export const sessionQueryOptions = queryOptions({
  queryKey: ["auth", "session"],
  queryFn: loadSession,
  staleTime: Number.POSITIVE_INFINITY,
  refetchOnMount: false,
  refetchOnWindowFocus: false,
});

/**
 * Records in the cached session which organization the server just made active.
 * To call as soon as it did: the refetch after it can fail, which leaves the old
 * session in the cache, and pages would name one organization and act in another.
 */
export const setCachedActiveOrganization = (
  queryClient: QueryClient,
  organizationId: string,
): void => {
  queryClient.setQueryData(sessionQueryOptions.queryKey, (prev) =>
    prev ? { ...prev, session: { ...prev.session, activeOrganizationId: organizationId } } : prev,
  );
};

export const orgsQueryOptions = queryOptions({
  queryKey: ["auth", "orgs"],
  queryFn: loadOrgs,
  staleTime: Number.POSITIVE_INFINITY,
  refetchOnMount: false,
  refetchOnWindowFocus: false,
});

export const accountsQueryOptions = queryOptions({
  queryKey: ["auth", "accounts"],
  queryFn: loadAccounts,
  staleTime: FIVE_MINUTES_MS,
});

export const sessionsQueryOptions = queryOptions({
  queryKey: ["auth", "sessions"],
  queryFn: loadSessions,
  staleTime: ONE_MINUTE_MS,
});

export const passkeysQueryOptions = queryOptions({
  queryKey: ["auth", "passkeys"],
  queryFn: loadPasskeys,
  staleTime: ONE_MINUTE_MS,
});
