import { Button } from "@better-update/ui/components/button";
import { CardDescription, CardTitle } from "@better-update/ui/components/card";
import { ClockIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, isRedirect, redirect, useRouter } from "@tanstack/react-router";

import { CenteredCardBody, CenteredCardPage } from "../components/centered-card-page";
import { GlobalLoading } from "../components/global-loading";
import { StatusMedallion } from "../components/status-medallion";
import { isApprovedUser } from "../lib/access";
import { authClient, rejectOnAuthClientError } from "../lib/auth-client";
import { ensureError } from "../lib/ensure-error";
import { logout } from "../lib/logout";
import { useApiMutation } from "../lib/use-api-mutation";
import { sessionQueryOptions } from "../queries/auth";

const PendingApproval = () => {
  const queryClient = useQueryClient();
  const router = useRouter();
  const { user } = Route.useRouteContext();

  const checkMutation = useApiMutation({
    mutationFn: async () =>
      rejectOnAuthClientError(
        // Past the cookie, which can repeat an old answer for five minutes.
        authClient.getSession({ query: { disableCookieCache: true } }),
        "Failed to check your account",
      ),
    onSuccess: async ({ data }) => {
      queryClient.setQueryData(sessionQueryOptions.queryKey, data);
      // Still waiting: stay here and say so. Anything else is for `beforeLoad`.
      if (!data?.user || isApprovedUser(data.user)) {
        await router.invalidate();
      }
    },
  });

  const logoutMutation = useApiMutation({
    mutationFn: async () => logout(queryClient),
  });

  return (
    <CenteredCardPage>
      <CenteredCardBody>
        <StatusMedallion tone="warning">
          <ClockIcon />
        </StatusMedallion>
        <div className="flex flex-col gap-1.5">
          <CardTitle className="text-xl font-semibold">Account pending approval</CardTitle>
          <CardDescription>
            Better Update is still in development and access is invite-only. Your account (
            <span className="font-medium">{user.email}</span>) is waiting for a superadmin to
            approve it. Once it&apos;s approved, press Check again to continue.
          </CardDescription>
          <output className="text-kumo-subtle text-sm">
            {checkMutation.isSuccess ? "Not approved yet." : null}
          </output>
        </div>
        <div className="mt-2 flex gap-2">
          <Button
            variant="primary"
            onClick={() => {
              checkMutation.mutate();
            }}
            loading={checkMutation.isPending}
          >
            Check again
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              logoutMutation.mutate();
            }}
            loading={logoutMutation.isPending}
          >
            Sign out
          </Button>
        </div>
      </CenteredCardBody>
    </CenteredCardPage>
  );
};

export const Route = createFileRoute("/pending-approval")({
  ssr: false,
  beforeLoad: async ({ context }) => {
    /* eslint-disable functional/no-try-statements, functional/no-let, functional/no-promise-reject, functional/no-throw-statements, typescript/only-throw-error, init-declarations -- TanStack Router idiom: beforeLoad must throw redirect Responses; only a session that is really absent leads to the login page */
    let session;
    try {
      session = await context.queryClient.query({ ...sessionQueryOptions, staleTime: "static" });
    } catch (error) {
      if (isRedirect(error)) {
        throw error;
      }
      throw ensureError(error, "Failed to load session");
    }
    if (!session?.user) {
      throw redirect({ to: "/auth/login", search: { redirectTo: "/pending-approval" } });
    }
    // Already approved → no reason to sit here.
    if (isApprovedUser(session.user)) {
      throw redirect({ to: "/" });
    }
    /* eslint-enable functional/no-try-statements, functional/no-let, functional/no-promise-reject, functional/no-throw-statements, typescript/only-throw-error, init-declarations */
    return { user: session.user };
  },
  pendingComponent: GlobalLoading,
  component: PendingApproval,
});
