import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { bearer } from "better-auth/plugins";

import type { BetterAuthPlugin } from "better-auth";

import { readSessionAccess } from "./memberships";

/**
 * What a user may reach before a superadmin approves them, or after the
 * approval is revoked: joining an organization, and choosing one. `create`
 * decides for itself (`allowUserToCreateOrganization`).
 */
const OPEN_ORGANIZATION_PATHS: ReadonlySet<string> = new Set([
  "/organization/accept-invitation",
  "/organization/create",
  "/organization/get-invitation",
  "/organization/list",
  "/organization/list-user-invitations",
  "/organization/reject-invitation",
  "/organization/set-active",
]);

/**
 * The approval gate for Better Auth's organization routes, which do not pass
 * through the management API's middleware. New routes are gated by default.
 */
export const organizationApprovalGate = (db: D1Database) => {
  const bearerHooks = bearer().hooks.before;

  return {
    id: "organization-approval-gate",
    hooks: {
      before: [
        {
          matcher: ({ path }) =>
            path?.startsWith("/organization/") === true && !OPEN_ORGANIZATION_PATHS.has(path),
          handler: createAuthMiddleware(async (ctx) => {
            // Better Auth applies what the `bearer` plugin does to the headers only
            // once every before-hook has run. Without the same step here the gate
            // could judge a cookie while the endpoint acts for the bearer.
            const [bearerHook] = bearerHooks;
            const rewritten = await bearerHook?.handler({ ...ctx, returnHeaders: false });
            const session = await getSessionFromCtx({
              ...ctx,
              headers: rewritten?.context.headers ?? ctx.headers,
            });
            if (!session) {
              return;
            }
            const access = await readSessionAccess(db, {
              userId: session.user.id,
              organizationId: null,
            });
            if (!access.approved && !access.isSuperadmin) {
              // eslint-disable-next-line functional/no-throw-statements, functional/no-promise-reject -- a hook refuses the request by throwing
              throw new APIError("FORBIDDEN", { message: "Account pending superadmin approval" });
            }
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
};
