import { isRecord } from "@better-update/type-guards";
import { toast } from "@better-update/ui/components/toast";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { Data, Effect } from "effect";

import type { QueryClient } from "@tanstack/react-query";

import {
  activateOrganization,
  getCachedActiveOrganization,
  openActiveOrganization,
  recordActiveOrganization,
} from "./active-organization";
import { authClient, rejectOnAuthClientError } from "./auth-client";
import { useApiMutation } from "./use-api-mutation";

class OrgMutationError extends Data.TaggedError("OrgMutationError")<{
  message: string;
  /** Better Auth's error code, for a caller that offers a way out of one. */
  code?: string | undefined;
  cause?: unknown;
}> {}

/**
 * Activates an organization that was just joined or created. Never rejects:
 * that step is done and cannot be repeated, so a failure reported here would
 * send the user into a second attempt that the server refuses.
 */
const activateNewOrganization = async (
  queryClient: QueryClient,
  organizationId: string,
): Promise<void> => {
  await activateOrganization(queryClient, organizationId).catch(async () => {
    // Reading the session past its cookie renews the cookie as well.
    const stored = await authClient
      .getSession({ query: { disableCookieCache: true } })
      .catch(() => null);
    if (stored?.data?.session.activeOrganizationId === organizationId) {
      recordActiveOrganization(queryClient, organizationId);
    }
  });
};

/**
 * Creates an organization and activates it in the session. Rejects when it was
 * not created, so `useApiMutation.onError` fires; returns the created org.
 */
export const createAndActivateOrg = async (
  queryClient: QueryClient,
  params: { name: string; slug: string },
): Promise<{ id: string }> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const created = yield* Effect.tryPromise(async () =>
        rejectOnAuthClientError(
          authClient.organization.create({
            ...params,
            // The set-active below writes the session and its cookie. Without
            // this, create writes the same two KV keys just before it, and KV
            // refuses a second write to a key within a second.
            keepCurrentActiveOrganization: true,
            fetchOptions: { disableSignal: true },
          }),
          "Failed to create organization",
        ),
      );

      if (!created.data) {
        return yield* new OrgMutationError({ message: "Failed to create organization" });
      }

      const { id } = created.data;
      yield* Effect.promise(async () => activateNewOrganization(queryClient, id));

      return created.data;
    }),
  );

/** Creates an organization, activates it and opens the console on it. */
export const useCreateAndActivateOrgMutation = (options?: { onSuccess: () => void }) => {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useApiMutation({
    mutationFn: async (params: { name: string; slug: string }) =>
      createAndActivateOrg(queryClient, params),
    onSuccess: async ({ id }) => {
      await openActiveOrganization(queryClient, router, "/");
      const activeOrgId = getCachedActiveOrganization(queryClient);
      if (activeOrgId !== undefined && activeOrgId !== id) {
        toast.success("Organization created", {
          description: "Open it from the organization switcher.",
        });
      }
      options?.onSuccess();
    },
  });
};

/** The organization a refused accept says the user already belongs to. */
const alreadyJoinedOrganization = (error: unknown): string | undefined =>
  isRecord(error) &&
  error["code"] === "ALREADY_A_MEMBER" &&
  typeof error["organizationId"] === "string"
    ? error["organizationId"]
    : undefined;

/**
 * Accepting makes the server store the new organization in the session, but the
 * session cookie, which answers for up to five minutes, still names the old
 * one. Activating the organization writes both.
 *
 * The server refuses a member's accept only after giving them the roles of the
 * invitation, so for them it is done as well. Returns whether that was the case.
 */
export const acceptInvitationAndActivateOrg = async (
  queryClient: QueryClient,
  invitationId: string,
): Promise<{ readonly wasMember: boolean }> => {
  const accepting = authClient.organization.acceptInvitation({ invitationId });
  const refused = await accepting.catch(() => null);
  const joinedId = alreadyJoinedOrganization(refused?.error);
  if (joinedId !== undefined) {
    await activateNewOrganization(queryClient, joinedId);
    return { wasMember: true };
  }
  const { data } = await rejectOnAuthClientError(accepting, "Failed to accept invitation");
  if (data) {
    await activateNewOrganization(queryClient, data.invitation.organizationId);
  }
  return { wasMember: false };
};

/**
 * Deletes an organization. Rejects on failure so `useMutation.onError` fires.
 * Uses Effect.fail instead of throw to satisfy functional/no-throw-statements.
 */
export const deleteOrg = async (organizationId: string): Promise<void> =>
  Effect.runPromise(
    Effect.asVoid(
      Effect.gen(function* () {
        const { error } = yield* Effect.tryPromise(async () =>
          authClient.organization.delete({ organizationId }),
        );
        if (error) {
          return yield* new OrgMutationError({
            message: error.message ?? "Failed to delete organization",
            code: error.code,
          });
        }
        return undefined;
      }),
    ),
  );

export const useDeleteOrgMutation = (options: {
  orgId: string;
  onSuccess: () => Promise<void> | void;
}) =>
  useApiMutation({
    mutationFn: async () => deleteOrg(options.orgId),
    onSuccess: options.onSuccess,
  });
