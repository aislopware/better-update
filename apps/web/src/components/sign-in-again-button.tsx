import { Button } from "@better-update/ui/components/button";
import { useQueryClient } from "@tanstack/react-query";
import { useMatch } from "@tanstack/react-router";

import type { ButtonProps } from "@better-update/ui/components/button";

import { logout } from "../lib/logout";
import { useApiMutation } from "../lib/use-api-mutation";

/**
 * For an action the server allows only within a day of signing in, while a
 * session lasts a week. It signs out first, because the login page sends a
 * signed-in visitor straight back, and the next sign-in returns to this page.
 *
 * The next session starts in the user's first organization, so the address names
 * the one in the page's `activeOrg` context, and that page activates it.
 */
export const SignInAgainButton = ({
  variant = "secondary",
}: {
  readonly variant?: ButtonProps["variant"];
}) => {
  const queryClient = useQueryClient();
  const organizationId = useMatch({
    strict: false,
    shouldThrow: false,
    select: (match) => match.context.activeOrg?.id,
  });
  const signInAgain = useApiMutation({
    mutationFn: async () => {
      const { pathname, search } = globalThis.location;
      const params = new URLSearchParams(search);
      if (organizationId !== undefined) {
        params.set("org", organizationId);
      }
      await logout(queryClient, params.size > 0 ? `${pathname}?${params.toString()}` : pathname);
    },
  });
  return (
    <Button
      type="button"
      variant={variant}
      onClick={() => {
        signInAgain.mutate();
      }}
      loading={signInAgain.isPending}
    >
      Sign in again
    </Button>
  );
};
