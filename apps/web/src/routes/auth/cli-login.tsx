import { Button } from "@better-update/ui/components/button";
import { CardDescription, CardTitle } from "@better-update/ui/components/card";
import { Link } from "@better-update/ui/components/link";
import { ClockIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

import { CenteredCardBody, CenteredCardPage } from "../../components/centered-card-page";
import { CliCommandBlock } from "../../components/cli-command-block";
import { SignInAgainButton } from "../../components/sign-in-again-button";
import { StatusMedallion } from "../../components/status-medallion";
import { activateOrganization } from "../../lib/active-organization";
import { authClient } from "../../lib/auth-client";
import {
  buildCliCallbackRedirect,
  buildCliLoginRedirectTarget,
  isAllowedCliCallbackUrl,
} from "../../lib/cli-login";
import { ensureError } from "../../lib/ensure-error";
import { orgsQueryOptions } from "../../queries/auth";

const cliLoginSearchSchema = z.object({
  // eslint-disable-next-line unicorn/prefer-top-level-await -- zod's .catch() is a sync validator fallback, not a Promise handler
  callbackUrl: z.string().catch(""),
  // The organization to log the CLI in to, for an address that outlives the
  // session: a new sign-in starts in the user's first one.
  // eslint-disable-next-line unicorn/prefer-top-level-await -- zod's .catch() is a sync validator fallback, not a Promise handler
  org: z.string().optional().catch(undefined),
});

const RetryInstructions = () => (
  <div className="mt-2 flex w-full flex-col gap-2 text-left">
    <CliCommandBlock commands={["better-update login"]} />
    <p className="text-kumo-subtle text-xs leading-relaxed">
      Return to your terminal and run the command again to retry. Need help? See the{" "}
      <Link
        variant="current"
        href="https://github.com/aislopware/better-update"
        target="_blank"
        rel="noreferrer"
      >
        CLI docs
      </Link>
      .
    </p>
  </div>
);

// The server starts a CLI login only from a sign-in of the last day, while a
// session lasts a week. The user presses the button because the login page sends
// a signed-in visitor straight back here: an automatic redirect would loop.
const SignInAgain = () => (
  <CenteredCardPage>
    <CenteredCardBody>
      <StatusMedallion tone="warning">
        <ClockIcon />
      </StatusMedallion>
      <div className="flex flex-col gap-1.5">
        <CardTitle className="text-xl font-semibold">Sign in again to continue</CardTitle>
        <CardDescription>
          You signed in more than a day ago. A CLI login needs a recent sign-in. Leave the command
          in your terminal running.
        </CardDescription>
      </div>
      <SignInAgainButton variant="primary" />
    </CenteredCardBody>
  </CenteredCardPage>
);

const CliLoginPage = () => {
  const { error, needsSignIn } = Route.useRouteContext();

  if (needsSignIn) {
    return <SignInAgain />;
  }

  return (
    <CenteredCardPage>
      <CenteredCardBody>
        <StatusMedallion tone="destructive">
          <WarningCircleIcon />
        </StatusMedallion>
        <div className="flex flex-col gap-1.5">
          <CardTitle className="text-xl font-semibold">CLI login failed</CardTitle>
          <CardDescription>{error}</CardDescription>
        </div>
        <RetryInstructions />
        <Button
          variant="secondary"
          onClick={() => {
            globalThis.location.assign("/");
          }}
        >
          Go to dashboard
        </Button>
      </CenteredCardBody>
    </CenteredCardPage>
  );
};

const failed = (error: string) => ({ error, needsSignIn: false });

export const Route = createFileRoute("/auth/cli-login")({
  validateSearch: cliLoginSearchSchema,
  beforeLoad: async ({ context, search }) => {
    if (!search.callbackUrl || !isAllowedCliCallbackUrl(search.callbackUrl)) {
      return failed("Invalid CLI callback URL.");
    }

    if (!context.session?.user) {
      // eslint-disable-next-line functional/no-throw-statements, functional/no-promise-reject, typescript/only-throw-error -- typed search-param inference on /auth/login requires inline redirect; the throwRedirect helper collapses generics
      throw redirect({
        to: "/auth/login",
        search: { redirectTo: buildCliLoginRedirectTarget(search.callbackUrl, search.org) },
      });
    }

    const orgs = await context.queryClient.query({ ...orgsQueryOptions, staleTime: "static" });
    const currentOrganizationId = context.session.session.activeOrganizationId;
    const requestedOrganizationId = orgs.find((org) => org.id === search.org)?.id;
    const organizationId = requestedOrganizationId ?? currentOrganizationId ?? orgs[0]?.id;

    if (!organizationId) {
      return failed("No organization is available for CLI login yet.");
    }

    // The CLI login takes the browser's active organization, and the CLI does not
    // say which one that is. So a failure ends here, not in another organization.
    if (organizationId !== currentOrganizationId) {
      const activationError = await activateOrganization(context.queryClient, organizationId).then(
        () => null,
        (error_: unknown) =>
          ensureError(error_, "Failed to select an organization for CLI login.").message,
      );
      if (activationError !== null) {
        return failed(activationError);
      }
    }

    const { data, error } = await authClient.oneTimeToken.generate();

    if (error?.code === "SESSION_NOT_FRESH") {
      return {
        error: "Your sign-in is too old for a CLI login.",
        needsSignIn: true,
        activeOrg: { id: organizationId },
      };
    }
    if (error || !data.token) {
      return failed(error?.message ?? "Failed to create a CLI login token.");
    }

    // eslint-disable-next-line functional/no-throw-statements, functional/no-promise-reject, typescript/only-throw-error -- TanStack Router redirect for CLI callback (absolute external URL)
    throw redirect({ href: buildCliCallbackRedirect(search.callbackUrl, data.token) });
  },
  component: CliLoginPage,
});
