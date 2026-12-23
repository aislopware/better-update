import { queryOptions } from "@tanstack/react-query";

import { authClient, rejectOnAuthClientError } from "../lib/auth-client";
import { ensureError } from "../lib/ensure-error";

// Invitations are now served by the IAM-gated ManagementApi endpoints
// (POST/GET/DELETE /api/invitations), not the better-auth organization plugin
// route. The typed query helper lives in the api-client; re-exported here so
// existing route imports keep their path. The member list and accepting an
// invitation still go through better-auth; its routes that change members are
// disabled on the server.
export { invitationsQueryOptions } from "@better-update/api-client/react";

// The current actor + active org, including the per-action capabilities the
// Members page gates on (canInviteMembers / canRemoveMembers).
// Computed server-side so the UI never diverges from the authorization gate.
// Re-exported here so route imports keep their path.
export { meQueryOptions } from "@better-update/api-client/react";

export type MemberItem = typeof authClient.$Infer.Member;

/**
 * The most members the server puts in one page (MEMBER_PAGE_LIMIT in apps/server).
 * It sorts them by join date, so every page continues where the one before it ended.
 */
const MEMBER_PAGE_SIZE = 99;

/* eslint-disable functional/no-try-statements, functional/no-promise-reject, functional/no-throw-statements -- queryFn throws a real Error so error screens show a readable message; better-auth can reject with undefined */
const loadMembers = async (orgId: string): Promise<MemberItem[]> => {
  const loadPage = async (offset: number) => {
    const { data } = await rejectOnAuthClientError(
      authClient.organization.listMembers({
        query: { organizationId: orgId, limit: MEMBER_PAGE_SIZE, offset },
      }),
      "Failed to load organization members",
    );
    return data;
  };
  try {
    const first = await loadPage(0);
    if (!first) {
      return [];
    }
    const pageCount = Math.ceil(first.total / MEMBER_PAGE_SIZE);
    const rest = await Promise.all(
      Array.from({ length: pageCount - 1 }, async (_unused, index) =>
        loadPage((index + 1) * MEMBER_PAGE_SIZE),
      ),
    );
    return [first, ...rest].flatMap((page) => page?.members ?? []);
  } catch (error) {
    throw ensureError(error, "Failed to load organization members");
  }
};
/* eslint-enable functional/no-try-statements, functional/no-promise-reject, functional/no-throw-statements */

export const membersQueryOptions = (orgId: string) =>
  queryOptions({
    queryKey: ["org", orgId, "members"],
    queryFn: async () => loadMembers(orgId),
    staleTime: 30_000,
  });
