import { APIError, createAuthEndpoint, freshSessionMiddleware } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { generateRandomString } from "better-auth/crypto";
import { Schema } from "effect";

import type { BetterAuthPlugin } from "better-auth";

import { findFirstMembershipOrgId, readSessionAccess } from "./memberships";

// The CLI holds a session of its own, minted here from a browser session. If it
// shared the browser's, switching organization in the dashboard would move a
// running command, and signing out there would end it. The mark is also what
// tells a CLI login from a browser cookie replayed as a bearer token.

const CLI_CLIENT = "cli";

/**
 * Session field that marks a CLI login. `input: false` keeps clients from
 * setting it. No default: Better Auth applies defaults over the value given to
 * `createSession`. Sessions live only in KV, so there is no column.
 */
export const CLI_SESSION_FIELDS = {
  client: { type: "string", required: false, input: false },
} as const;

export const isCliSession = (session: Readonly<Record<string, unknown>>): boolean =>
  session["client"] === CLI_CLIENT;

const ONE_TIME_TOKEN_TTL_MS = 3 * 60 * 1000;

const tokenIdentifier = (token: string): string => `one-time-token:${token}`;

const auditCliLogin = async (
  db: D1Database,
  params: {
    readonly organizationId: string;
    readonly userId: string;
    readonly email: string;
    readonly sessionId: string;
  },
): Promise<void> => {
  await db
    .prepare(
      `INSERT INTO "audit_logs"
         ("id", "organization_id", "actor_id", "actor_email", "action", "resource_type", "resource_id", "source")
       VALUES (?, ?, ?, ?, 'cli.login', 'vaultAccess', ?, 'session')`,
    )
    .bind(crypto.randomUUID(), params.organizationId, params.userId, params.email, params.sessionId)
    .run();
};

/* eslint-disable functional/no-throw-statements, functional/no-promise-reject -- a Better Auth endpoint answers an error by throwing an APIError */

/**
 * The organization a CLI login starts in and is audited in: the browser's active
 * one, or else the user's first. The browser session names it from KV, where it
 * stays after the user left the organization or it was deleted. Without any there
 * is no login: nothing could be used with it, and no audit log could record it.
 */
const startingOrganization = async (
  db: D1Database,
  params: { readonly userId: string; readonly active: unknown },
): Promise<string> => {
  const { userId, active } = params;
  if (typeof active === "string") {
    const { member } = await readSessionAccess(db, { userId, organizationId: active });
    if (member !== null) {
      return active;
    }
  }
  const first = await findFirstMembershipOrgId(db, userId);
  if (first === null) {
    throw new APIError("FORBIDDEN", {
      code: "NO_ORGANIZATION",
      message: "You are not a member of any organization. Join or create one, then log in again.",
    });
  }
  return first;
};

/**
 * The browser→CLI handoff, in place of Better Auth's `oneTimeToken` plugin and
 * under its two paths, so an installed CLI and the web client need no change.
 * The stock plugin hands the CLI the browser's own session.
 */
export const cliLogin = (db: D1Database) =>
  ({
    id: "cli-login",
    endpoints: {
      generateOneTimeToken: createAuthEndpoint(
        "/one-time-token/generate",
        // A sign-in from the last 24 hours: a CLI session skips the passkey
        // step-up, so an old stolen cookie must not be enough to mint one.
        { method: "GET", use: [freshSessionMiddleware] },
        async (ctx) => {
          const { session, user } = ctx.context.session;
          // Neither may turn itself into a new, longer login.
          if (isCliSession(session) || session["impersonatedBy"]) {
            throw new APIError("FORBIDDEN", {
              code: "BROWSER_SIGN_IN_REQUIRED",
              message: "Only your own browser sign-in can start a CLI login.",
            });
          }
          // Checked again at the exchange; here the browser can show the refusal.
          await startingOrganization(db, {
            userId: user.id,
            active: session["activeOrganizationId"],
          });
          const token = generateRandomString(32);
          await ctx.context.internalAdapter.createVerificationValue({
            identifier: tokenIdentifier(token),
            value: session.token,
            expiresAt: new Date(Date.now() + ONE_TIME_TOKEN_TTL_MS),
          });
          return ctx.json({ token });
        },
      ),

      verifyOneTimeToken: createAuthEndpoint(
        "/one-time-token/verify",
        {
          method: "POST",
          body: Schema.toStandardSchemaV1(Schema.Struct({ token: Schema.String })),
        },
        async (ctx) => {
          const { internalAdapter } = ctx.context;
          const handoff = await internalAdapter.consumeVerificationValue(
            tokenIdentifier(ctx.body.token),
          );
          if (!handoff || handoff.expiresAt < new Date()) {
            throw new APIError("BAD_REQUEST", { message: "Invalid token" });
          }
          const browser = await internalAdapter.findSession(handoff.value);
          if (!browser || browser.session.expiresAt < new Date()) {
            throw new APIError("BAD_REQUEST", { message: "Session not found" });
          }

          const organizationId = await startingOrganization(db, {
            userId: browser.user.id,
            active: browser.session["activeOrganizationId"],
          });
          const session = await internalAdapter.createSession(browser.user.id, false, {
            client: CLI_CLIENT,
            activeOrganizationId: organizationId,
          });
          await auditCliLogin(db, {
            organizationId,
            userId: browser.user.id,
            email: browser.user.email,
            sessionId: session.id,
          });

          // `bearer()` copies this cookie to `set-auth-token`, which the CLI reads.
          const login = { session, user: browser.user };
          await setSessionCookie(ctx, login);
          return ctx.json(login);
        },
      ),
    },
  }) satisfies BetterAuthPlugin;
/* eslint-enable functional/no-throw-statements, functional/no-promise-reject */
