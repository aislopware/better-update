import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";

import { AppShellSkeleton } from "../components/app-shell-skeleton";
import { isApprovedUser } from "../lib/access";
import { claimEnvVaultSession, clearEnvVaultSession } from "../lib/env-vault/cache";
import { orgsQueryOptions, sessionQueryOptions } from "../queries/auth";

export const Route = createFileRoute("/_authed")({
  ssr: false,
  beforeLoad: async ({ context, location }) => {
    /* eslint-disable functional/no-throw-statements, functional/no-promise-reject, typescript/only-throw-error -- TanStack Router idiom: beforeLoad must throw redirect Responses */
    // A failed request rejects and reaches the error screen, whose button retries
    // it: only a session that is really absent leads to the login page.
    const session = await context.queryClient.query({
      ...sessionQueryOptions,
      staleTime: "static",
    });
    if (!session?.user) {
      clearEnvVaultSession();
      throw redirect({
        to: "/auth/login",
        search: { redirectTo: location.href },
      });
    }
    claimEnvVaultSession(session.session.id);
    // Dev-phase gate: a signed-in but unapproved user can hold a session yet
    // cannot use the app until a superadmin approves them.
    if (!isApprovedUser(session.user)) {
      throw redirect({ to: "/pending-approval" });
    }
    /* eslint-enable functional/no-throw-statements, functional/no-promise-reject, typescript/only-throw-error */
    const orgs = await context.queryClient.query({ ...orgsQueryOptions, staleTime: "static" });
    return { session, user: session.user, orgs };
  },
  // No `pendingMs: 0` here: this layout's beforeLoad is an auth/org redirect
  // guard. Showing the skeleton instantly would let it render while a nested
  // beforeLoad redirect is in flight, triggering a TanStack Router mid-transition
  // throw (the default pending delay lets fast redirects resolve first).
  pendingComponent: AppShellSkeleton,
  component: () => <Outlet />,
});
