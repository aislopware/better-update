import { Badge } from "@better-update/ui/components/badge";
import { Button } from "@better-update/ui/components/button";
import { Empty } from "@better-update/ui/components/empty";
import { toast, toastManager } from "@better-update/ui/components/toast";
import { ClockCountdownIcon, MonitorIcon } from "@phosphor-icons/react";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { PageHeader } from "../../../../components/page-header";
import { SignInAgainButton } from "../../../../components/sign-in-again-button";
import { TableSkeleton } from "../../../../components/skeletons";
import { authClient, rejectOnAuthClientError } from "../../../../lib/auth-client";
import {
  ClientPaginationBar,
  ListPanel,
  ListPanelFooter,
  ListPanelRow,
  useClientPagination,
} from "../../../../lib/data-table";
import { RelativeTime } from "../../../../lib/relative-time";
import { useApiMutation } from "../../../../lib/use-api-mutation";
import { parseUserAgent } from "../../../../lib/user-agent";
import { sessionQueryOptions, sessionsQueryOptions } from "../../../../queries/auth";

// Local dev and some proxies record an all-zero address — showing it reads as
// a bug, so treat it as absent.
const displayIp = (ip: string | null | undefined): string | undefined => {
  if (!ip) {
    return undefined;
  }
  return /^[0:.]+$/u.test(ip) ? undefined : ip;
};

const SessionsList = () => {
  const queryClient = useQueryClient();
  const {
    data: { needsSignIn, sessions },
  } = useSuspenseQuery(sessionsQueryOptions);
  const { data: currentSession } = useSuspenseQuery(sessionQueryOptions);
  const currentToken = currentSession?.session.token;
  const pagination = useClientPagination(sessions, "session");

  // invalidate (not reset): a reset drops the data and blanks the whole page.
  const refreshSessions = async () => {
    await queryClient.invalidateQueries({ queryKey: sessionsQueryOptions.queryKey });
  };

  const revokeMutation = useApiMutation({
    mutationFn: async (token: string) =>
      rejectOnAuthClientError(authClient.revokeSession({ token }), "Failed to revoke session"),
    onSuccess: async (result) => {
      // The server re-reads the session after deleting it, and the store can
      // still answer with the old copy for a while.
      if (result.data?.status === false) {
        toastManager.add({
          title: "Revocation sent. It can take a minute to apply.",
          variant: "info",
        });
      } else {
        toast.success("Session revoked");
      }
      await refreshSessions();
    },
  });

  const revokeAllMutation = useApiMutation({
    mutationFn: async () =>
      rejectOnAuthClientError(authClient.revokeOtherSessions(), "Failed to revoke sessions"),
    onSuccess: async () => {
      toast.success("All other sessions revoked");
      await refreshSessions();
    },
  });

  const revokingToken = revokeMutation.isPending ? revokeMutation.variables : undefined;
  const isRevokingAll = revokeAllMutation.isPending;

  return (
    <>
      <PageHeader
        title="Sessions"
        description="Devices currently signed in to your account."
        actions={
          // Revoking the others works without a recent sign-in, so it stays offered.
          needsSignIn || sessions.length > 1 ? (
            <Button
              variant="secondary"
              onClick={() => {
                revokeAllMutation.mutate();
              }}
              loading={isRevokingAll}
            >
              Revoke all others
            </Button>
          ) : null
        }
      />
      {/* One frame with hairlines between the rows, not a bordered box per
          session: an account signed in on twenty devices drew twenty boxes down
          a page, each one its own object to look at. A page of sessions is a
          list, and the count closes it like every other list here. */}
      {needsSignIn ? (
        <Empty
          icon={<ClockCountdownIcon />}
          title="Sign in again to see your sessions"
          description="For your security, the list is available for a day after you sign in."
          contents={<SignInAgainButton />}
        />
      ) : (
        <ListPanel>
          {pagination.pageItems.map((session) => {
            const isCurrent = session.token === currentToken;
            const isRevoking = revokingToken === session.token;
            return (
              <ListPanelRow
                key={session.id}
                media={<MonitorIcon weight="bold" />}
                title={
                  <>
                    <span className="truncate">
                      {session.userAgent ? parseUserAgent(session.userAgent) : "Unknown device"}
                    </span>
                    {isCurrent ? <Badge variant="success">This device</Badge> : null}
                  </>
                }
                description={
                  <>
                    {displayIp(session.ipAddress) ? `${displayIp(session.ipAddress)} · ` : ""}
                    Signed in <RelativeTime value={session.createdAt} />
                  </>
                }
                actions={
                  isCurrent ? null : (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        revokeMutation.mutate(session.token);
                      }}
                      disabled={isRevoking || isRevokingAll || revokeMutation.isPending}
                      loading={isRevoking}
                    >
                      Revoke
                    </Button>
                  )
                }
              />
            );
          })}
          <ListPanelFooter>
            <ClientPaginationBar state={pagination} />
          </ListPanelFooter>
        </ListPanel>
      )}
    </>
  );
};

const SessionsPagePending = () => (
  <>
    <PageHeader title="Sessions" description="Devices currently signed in to your account." />
    <TableSkeleton columns={2} rows={4} />
  </>
);

export const Route = createFileRoute("/_authed/_app/account/sessions")({
  beforeLoad: async ({ context }) => {
    await context.queryClient.query({ ...sessionsQueryOptions, staleTime: "static" });
  },
  pendingComponent: SessionsPagePending,
  pendingMs: 0,
  pendingMinMs: 0,
  component: SessionsList,
});
