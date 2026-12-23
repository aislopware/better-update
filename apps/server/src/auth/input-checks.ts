import { APIError, createAuthMiddleware } from "better-auth/api";
import { isPlainObject } from "es-toolkit";

import type { BetterAuthPlugin } from "better-auth";

// The name and the image travel in the session cookie cache with every request,
// so they are kept well below the size of a header.
const MAX_NAME_LENGTH = 255;
const MAX_IMAGE_LENGTH = 2048;

const isText = (value: unknown, maxLength: number): boolean =>
  typeof value === "string" && value.length <= maxLength;

/** What pages through a list: absent, or a whole number SQLite can hold. */
const isPageNumber = (value: unknown): boolean =>
  value === undefined || Number.isSafeInteger(Number(value));

const badRequest = (message: string) => new APIError("BAD_REQUEST", { message });

/**
 * Better Auth passes these inputs to the database as they came, where a value
 * D1 cannot bind or a column it does not have is a server error. Nothing of ours
 * sorts or filters the member list, so that is refused altogether.
 */
export const authInputChecks = () =>
  ({
    id: "input-checks",
    hooks: {
      before: [
        {
          matcher: ({ path }) => path === "/organization/list-members",
          // eslint-disable-next-line typescript/require-await -- the hook type requires a Promise return
          handler: createAuthMiddleware(async (ctx) => {
            if (ctx.query?.["sortBy"] !== undefined || ctx.query?.["filterField"] !== undefined) {
              // eslint-disable-next-line functional/no-throw-statements, functional/no-promise-reject -- a hook refuses the request by throwing
              throw badRequest("The member list cannot be sorted or filtered");
            }
            if (!isPageNumber(ctx.query?.["limit"]) || !isPageNumber(ctx.query?.["offset"])) {
              // eslint-disable-next-line functional/no-throw-statements, functional/no-promise-reject -- a hook refuses the request by throwing
              throw badRequest("limit and offset must be whole numbers");
            }
          }),
        },
        {
          matcher: ({ path }) => path === "/update-user",
          // eslint-disable-next-line typescript/require-await -- the hook type requires a Promise return
          handler: createAuthMiddleware(async (ctx) => {
            const { name, image } = isPlainObject(ctx.body) ? ctx.body : {};
            if (name !== undefined && !isText(name, MAX_NAME_LENGTH)) {
              // eslint-disable-next-line functional/no-throw-statements, functional/no-promise-reject -- a hook refuses the request by throwing
              throw badRequest(`The name must be text of at most ${MAX_NAME_LENGTH} characters`);
            }
            if (image !== undefined && image !== null && !isText(image, MAX_IMAGE_LENGTH)) {
              // eslint-disable-next-line functional/no-throw-statements, functional/no-promise-reject -- a hook refuses the request by throwing
              throw badRequest(
                `The image must be a URL of at most ${MAX_IMAGE_LENGTH} characters, or null`,
              );
            }
          }),
        },
      ],
    },
  }) satisfies BetterAuthPlugin;
