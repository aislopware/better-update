import { createAuthMiddleware } from "better-auth/api";

import type { BetterAuthPlugin } from "better-auth";

/**
 * The most members one page of `/organization/list-members` can hold: Better
 * Auth binds one parameter per member and one for its LIMIT, and D1 accepts 100
 * in a statement.
 */
export const MEMBER_PAGE_LIMIT = 99;

const pageLimit = (requested: unknown): number => {
  const limit = Number(requested);
  return Number.isInteger(limit) && limit > 0
    ? Math.min(limit, MEMBER_PAGE_LIMIT)
    : MEMBER_PAGE_LIMIT;
};

/**
 * Shortens a longer page to that length; `total` tells the caller to read on.
 * Pages continue one another only in a fixed order, so the list is sorted by the
 * date of the membership, oldest first. A caller's own order never gets here: see
 * `authInputChecks`.
 */
export const memberListLimit = () =>
  ({
    id: "member-list-limit",
    hooks: {
      before: [
        {
          matcher: ({ path }) => path === "/organization/list-members",
          // eslint-disable-next-line typescript/require-await -- better-auth's middleware type requires a Promise return; the rewrite is synchronous
          handler: createAuthMiddleware(async (ctx) => ({
            context: {
              query: {
                limit: pageLimit(ctx.query?.["limit"]),
                sortBy: "createdAt",
              },
            },
          })),
        },
      ],
    },
  }) satisfies BetterAuthPlugin;
