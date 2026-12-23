import { Banner } from "@better-update/ui/components/banner";
import { Button } from "@better-update/ui/components/button";
import { toast } from "@better-update/ui/components/toast";
import { GithubLogoIcon, GoogleLogoIcon, KeyIcon, WarningIcon } from "@phosphor-icons/react";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import type { Icon } from "@phosphor-icons/react";

import { PageHeader } from "../../../../components/page-header";
import { SignInAgainButton } from "../../../../components/sign-in-again-button";
import { TableSkeleton } from "../../../../components/skeletons";
import {
  authClient,
  isSessionNotFreshError,
  rejectOnAuthClientError,
} from "../../../../lib/auth-client";
import { ListPanel, ListPanelRow } from "../../../../lib/data-table";
import { SITE } from "../../../../lib/site-config";
import { useApiMutation } from "../../../../lib/use-api-mutation";
import { accountsQueryOptions } from "../../../../queries/auth";
import { linkErrorMessage } from "./-link-error";

const connectionsSearchSchema = z.object({
  // Set by a failed account link.
  // eslint-disable-next-line unicorn/prefer-top-level-await -- zod's .catch() is a sync validator fallback, not a Promise handler
  error: z.string().optional().catch(undefined),
});

type SocialProviderId = "github" | "google";

interface ProviderMeta {
  readonly id: SocialProviderId | "credential";
  readonly label: string;
  readonly description: string;
  readonly icon: Icon;
}

const PROVIDERS: readonly ProviderMeta[] = [
  {
    id: "credential",
    label: "Email & password",
    description: "Sign in with your email address and password.",
    icon: KeyIcon,
  },
  {
    id: "github",
    label: "GitHub",
    description: "Sign in with your GitHub account.",
    icon: GithubLogoIcon,
  },
  {
    id: "google",
    label: "Google",
    description: "Sign in with your Google account.",
    icon: GoogleLogoIcon,
  },
];

const ConnectionsList = () => {
  const { error: linkErrorCode } = Route.useSearch();
  const queryClient = useQueryClient();
  const { data: accounts } = useSuspenseQuery(accountsQueryOptions);

  // Better Auth 1.7 keys an account on (issuer, accountId) rather than its provider id, so
  // unlinking selects the local account row by its own id instead of naming the provider.
  const unlinkMutation = useApiMutation({
    mutationFn: async (accountId: string) =>
      rejectOnAuthClientError(authClient.unlinkAccount({ accountId }), "Failed to unlink account"),
    onSuccess: async () => {
      toast.success("Account unlinked");
      await queryClient.invalidateQueries({ queryKey: accountsQueryOptions.queryKey });
    },
  });

  const linkMutation = useApiMutation({
    mutationFn: async (provider: SocialProviderId) =>
      rejectOnAuthClientError(
        authClient.linkSocial({
          provider,
          callbackURL: "/account/connections",
          // Without it a refusal goes to the login page, which sends a signed-in
          // user on to the home page and loses the reason.
          errorCallbackURL: "/account/connections",
        }),
        "Failed to connect the account",
      ),
  });

  // Password sign-in exists only on test deployments, and connecting a provider this
  // deployment has not set up always fails. An account that has either still sees it.
  const providers = PROVIDERS.filter(
    ({ id }) =>
      (id !== "credential" && SITE.socialLogin[id]) ||
      accounts.some((account) => account.providerId === id),
  );
  const linkingProviderId = linkMutation.isPending ? linkMutation.variables : undefined;
  const unlinkingAccountId = unlinkMutation.isPending ? unlinkMutation.variables : undefined;

  return (
    <>
      <PageHeader
        title="Connections"
        description="Linked sign-in methods. You must keep at least one active."
      />
      {linkErrorCode === undefined ? null : (
        <Banner
          variant="error"
          role="alert"
          icon={<WarningIcon weight="fill" />}
          title="Account not connected"
          description={linkErrorMessage(linkErrorCode)}
        />
      )}
      {isSessionNotFreshError(unlinkMutation.error) ? (
        <Banner
          variant="alert"
          role="alert"
          icon={<WarningIcon weight="fill" />}
          title="Sign in again to disconnect an account"
          description="Disconnecting one needs a sign-in from the last day."
          action={<SignInAgainButton />}
        />
      ) : null}
      <ListPanel>
        {providers.map((provider) => {
          const { id } = provider;
          const linked = accounts.find((account) => account.providerId === id);
          const isLinked = Boolean(linked);
          const isUnlinking = linked !== undefined && unlinkingAccountId === linked.id;
          const canUnlink = isLinked && id !== "credential" && accounts.length > 1;
          return (
            <ListPanelRow
              key={id}
              media={<provider.icon weight="bold" />}
              title={<span className="truncate">{provider.label}</span>}
              description={provider.description}
              actions={
                <>
                  {id !== "credential" && !isLinked ? (
                    <Button
                      variant="secondary"
                      onClick={() => {
                        linkMutation.mutate(id);
                      }}
                      disabled={linkMutation.isPending}
                      loading={linkingProviderId === id}
                    >
                      Connect
                    </Button>
                  ) : null}
                  {canUnlink && linked ? (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        unlinkMutation.mutate(linked.id);
                      }}
                      disabled={isUnlinking || unlinkMutation.isPending}
                      loading={isUnlinking}
                    >
                      Disconnect
                    </Button>
                  ) : null}
                  {isLinked && !canUnlink ? (
                    <span className="text-kumo-subtle text-xs">Connected</span>
                  ) : null}
                </>
              }
            />
          );
        })}
      </ListPanel>
    </>
  );
};

const ConnectionsPagePending = () => (
  <>
    <PageHeader
      title="Connections"
      description="Linked sign-in methods. You must keep at least one active."
    />
    <TableSkeleton columns={2} rows={2} hasFooter={false} />
  </>
);

export const Route = createFileRoute("/_authed/_app/account/connections")({
  validateSearch: connectionsSearchSchema,
  beforeLoad: async ({ context }) => {
    await context.queryClient.query({ ...accountsQueryOptions, staleTime: "static" });
  },
  pendingComponent: ConnectionsPagePending,
  pendingMs: 0,
  pendingMinMs: 0,
  component: ConnectionsList,
});
