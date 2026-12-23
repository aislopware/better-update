import { useMountEffect } from "@better-update/react-hooks";
import { LinkButton } from "@better-update/ui/components/button";
import { Loader } from "@better-update/ui/components/loader";
import { toast } from "@better-update/ui/components/toast";
import { CheckCircleIcon, EnvelopeSimpleIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { z } from "zod";

import { CenteredCardBody, CenteredCardPage } from "../components/centered-card-page";
import { GlobalLoading } from "../components/global-loading";
import { StatusMedallion } from "../components/status-medallion";
import { openActiveOrganization } from "../lib/active-organization";
import { AuthClientError } from "../lib/auth-client";
import { acceptInvitationAndActivateOrg } from "../lib/org-mutations";
import { useApiMutation } from "../lib/use-api-mutation";
import { sessionQueryOptions } from "../queries/auth";

const acceptSearchSchema = z.object({
  id: z.string().min(1),
});

const AcceptInvitationPage = () => {
  const { id } = Route.useSearch();
  const router = useRouter();
  const queryClient = useQueryClient();

  const accept = useApiMutation({
    mutationFn: async () => acceptInvitationAndActivateOrg(queryClient, id),
    onSuccess: async ({ wasMember }) => {
      await openActiveOrganization(queryClient, router, "/");
      if (wasMember) {
        toast.success("You are already a member of this organization");
      }
    },
  });

  const { mutate, isPending, isSuccess, isError, error } = accept;

  useMountEffect(() => {
    mutate();
  });

  return (
    <CenteredCardPage>
      <CenteredCardBody>
        <Body isError={isError} isSuccess={isSuccess} isPending={isPending} error={error} />
      </CenteredCardBody>
    </CenteredCardPage>
  );
};

interface BodyProps {
  readonly isError: boolean;
  readonly isSuccess: boolean;
  readonly isPending: boolean;
  readonly error: unknown;
}

// Better Auth gives one answer for every link that is no longer open.
const failureMessage = (error: unknown): string => {
  if (error instanceof AuthClientError && error.code === "INVITATION_NOT_FOUND") {
    return "This invitation was replaced, canceled, already used, or has expired. Open the newest invitation email, or ask for a new one.";
  }
  return error instanceof Error ? error.message : "Failed to accept invitation";
};

const Body = ({ isError, isSuccess, isPending, error }: BodyProps) => {
  if (isError) {
    return <FailedState message={failureMessage(error)} />;
  }
  if (isSuccess) {
    return <SuccessState />;
  }
  return <PendingState isPending={isPending} />;
};

const PendingState = ({ isPending }: { readonly isPending: boolean }) => (
  <>
    <StatusMedallion tone="neutral">
      <Loader size={24} data-state={isPending ? "pending" : "idle"} />
    </StatusMedallion>
    <div className="flex flex-col gap-1.5">
      <h1 className="font-heading text-kumo-default text-xl font-semibold">Accepting invitation</h1>
      <p className="text-kumo-subtle text-sm">Hang on while we add you to the organization.</p>
    </div>
  </>
);

const SuccessState = () => (
  <>
    <StatusMedallion tone="success">
      <CheckCircleIcon />
    </StatusMedallion>
    <div className="flex flex-col gap-1.5">
      <h1 className="font-heading text-kumo-default text-xl font-semibold">Invitation accepted</h1>
      <p className="text-kumo-subtle text-sm">Redirecting you to your dashboard…</p>
    </div>
  </>
);

const FailedState = ({ message }: { readonly message: string }) => (
  <>
    <StatusMedallion tone="destructive">
      <EnvelopeSimpleIcon />
    </StatusMedallion>
    <div className="flex flex-col gap-1.5">
      <h1 className="font-heading text-kumo-default text-xl font-semibold">
        Could not accept invitation
      </h1>
      <p className="text-kumo-subtle text-sm">{message}</p>
    </div>
    <LinkButton variant="primary" className="mt-2" href="/">
      Go to dashboard
    </LinkButton>
  </>
);

export const Route = createFileRoute("/accept-invitation")({
  validateSearch: acceptSearchSchema,
  ssr: false,
  beforeLoad: async ({ context, location }) => {
    // A failed request rejects and reaches the error screen: only a session that
    // is really absent leads to the login page.
    const session = await context.queryClient.query({
      ...sessionQueryOptions,
      staleTime: "static",
    });
    if (!session?.user) {
      // eslint-disable-next-line functional/no-throw-statements, functional/no-promise-reject, typescript/only-throw-error -- TanStack Router idiom: throw redirect preserves typed search-param inference
      throw redirect({
        to: "/auth/login",
        search: { redirectTo: location.href },
      });
    }
  },
  pendingComponent: GlobalLoading,
  pendingMs: 0,
  pendingMinMs: 0,
  component: AcceptInvitationPage,
});
