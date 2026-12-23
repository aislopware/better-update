import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { admin, bearer, organization } from "better-auth/plugins";

import { organizationApprovalGate } from "./auth/approval-gate";
import { CLI_SESSION_FIELDS, cliLogin } from "./auth/cli-session";
import { authInputChecks } from "./auth/input-checks";
import { MEMBER_PAGE_LIMIT, memberListLimit } from "./auth/member-list-limit";
import { findFirstMembershipOrgId, readSessionAccess } from "./auth/memberships";
import {
  applyAcceptedInvitation,
  applyInvitationGrants,
  prepareNewOrganization,
  sweepInvitationGrants,
} from "./auth/org-lifecycle";
import { organizationDeletionHooks } from "./auth/organization-deletion";
import { hashPassword, verifyPassword } from "./auth/password";
import { authRateLimit } from "./auth/rate-limit";
import {
  createKvSecondaryStorage,
  createReadOnlyKvSecondaryStorage,
} from "./auth/secondary-storage";
import {
  isUnverifiedIdentity,
  mayCreateOrganization,
  newUserAccess,
  parseSuperadminEmails,
} from "./auth/superadmin";
import { structuredLog } from "./middleware/logging";

// Snake_case column mapping for the Better Auth `admin` plugin (role/banned use
// matching column names; only these two need remapping, plus the session
// impersonation back-reference). See migration 0053.
const ADMIN_PLUGIN_SCHEMA = {
  user: { fields: { banReason: "ban_reason", banExpires: "ban_expires" } },
  session: { fields: { impersonatedBy: "impersonated_by" } },
} as const;

// Snake_case column mapping for the `@better-auth/passkey` plugin's `passkey`
// table (migration 0072) — only its camelCase fields need remapping. The plugin
// is registered ONLY when WEBAUTHN_RP_ID is set (see `createAuth`), so this map
// is inert until the web env-vault is enabled.
const PASSKEY_PLUGIN_SCHEMA = {
  passkey: {
    fields: {
      publicKey: "public_key",
      userId: "user_id",
      credentialID: "credential_id",
      deviceType: "device_type",
      backedUp: "backed_up",
      createdAt: "created_at",
    },
  },
} as const;

// Snake_case column mapping for the `organization` plugin's tables (all static —
// no `env` capture — so it lives at module scope). Fine-grained authz now lives in
// the IAM policy/group model (not better-auth dynamic-AC), so the
// `organizationRole` mapping is gone.
const ORGANIZATION_PLUGIN_SCHEMA = {
  session: { fields: { activeOrganizationId: "active_organization_id" } },
  organization: { fields: { createdAt: "created_at" } },
  member: {
    fields: { userId: "user_id", organizationId: "organization_id", createdAt: "created_at" },
  },
  invitation: {
    fields: {
      organizationId: "organization_id",
      inviterId: "inviter_id",
      expiresAt: "expires_at",
      createdAt: "created_at",
    },
  },
} as const;

// Better Auth's organization routes that change members, invitations or the
// organization itself, or read its invitations. Their default access control
// lets any admin mint, invite and depose admins, and they skip our vault
// cleanup and audit log. The same work goes through the management API
// (/api/invitations, /api/members, /api/organization). They answer 404;
// server-side `auth.api.*` calls are not affected. A test fails when a library
// upgrade adds an organization route that is not sorted into one list or the other.
export const DISABLED_ORGANIZATION_PATHS = [
  "/organization/invite-member",
  "/organization/cancel-invitation",
  "/organization/update-member-role",
  "/organization/remove-member",
  "/organization/leave",
  "/organization/update",
  "/organization/list-invitations",
  "/organization/get-full-organization",
];

type AuthEnv = Env & {
  readonly GITHUB_CLIENT_ID?: string;
  readonly GITHUB_CLIENT_SECRET?: string;
  readonly GOOGLE_CLIENT_ID?: string;
  readonly GOOGLE_CLIENT_SECRET?: string;
  readonly SUPERADMIN_EMAILS?: string;
  readonly ORG_CREATION?: string;
  readonly TEST_MODE?: string;
  // WebAuthn / passkey config for the web env-vault step-up (P4). When
  // WEBAUTHN_RP_ID is unset the passkey plugin is NOT registered (prod default).
  // Passkeys are used ONLY on the vault origin (the step-up + enrollment both run
  // there), so WEBAUTHN_RP_ID is that exact host — the vault origin (BU_VAULT_HOST) —
  // which binds each credential to the vault origin alone (a passkey's rpID must be
  // a registrable suffix of the origin it is used on; the exact host is the most
  // restrictive valid value). It deliberately does NOT cover the dashboard
  // origin: enrollment there is redirected to the vault origin.
  readonly WEBAUTHN_RP_ID?: string;
  readonly WEBAUTHN_RP_NAME?: string;
  // Comma-separated allowed WebAuthn origins. With rpID scoped to the vault host
  // this is just the vault origin, e.g. "https://vault.example.com"; the
  // dashboard origin stays a trusted origin via BETTER_AUTH_URL.
  readonly WEBAUTHN_ORIGINS?: string;
  // Registrable domain to scope the session cookie to (e.g. ".example.com") so
  // the vault origin — a sibling of the dashboard — carries the dashboard session.
  // UNSET = host-only cookies (the prod default, unchanged). Setting it is a
  // deliberate go-live step: it widens the session cookie to ALL first-party
  // subdomains of that registrable domain and forces a one-time re-login as the
  // host-only cookie is replaced by the domain-scoped one. Without it the vault
  // origin cannot obtain a session (OAuth sign-in lands host-only on the
  // dashboard origin), so the env-vault UI is unreachable. See spec 11b.
  readonly WEBAUTHN_COOKIE_DOMAIN?: string;
};

// A user may create an organization only once approved (or if they are a
// superadmin); `ORG_CREATION = "superadmin"` narrows that to superadmins alone.
// Org creation runs through Better Auth's own routes, not our HttpApi
// middleware, so it needs its own gate.
const userMayCreateOrganization = async (env: AuthEnv, userId: string): Promise<boolean> => {
  const access = await readSessionAccess(env.DB, { userId, organizationId: null });
  return mayCreateOrganization(
    { approved: access.approved, role: access.userRole },
    env.ORG_CREATION,
  );
};

const trimOptionalBinding = (value: string | undefined): string =>
  // eslint-disable-next-line eslint-js/no-restricted-syntax -- optional OAuth env feature-gate; empty string means feature disabled
  value?.trim() ?? "";

export const isGithubEnabled = (env: AuthEnv): boolean => {
  const id = trimOptionalBinding(env.GITHUB_CLIENT_ID);
  const secret = trimOptionalBinding(env.GITHUB_CLIENT_SECRET);
  return id.length > 0 && secret.length > 0;
};

export const isGoogleEnabled = (env: AuthEnv): boolean => {
  const id = trimOptionalBinding(env.GOOGLE_CLIENT_ID);
  const secret = trimOptionalBinding(env.GOOGLE_CLIENT_SECRET);
  return id.length > 0 && secret.length > 0;
};

const buildAuth = (env: AuthEnv, secondaryStorage = createKvSecondaryStorage(env.SESSION_KV)) => {
  const githubClientId = trimOptionalBinding(env.GITHUB_CLIENT_ID);
  const githubClientSecret = trimOptionalBinding(env.GITHUB_CLIENT_SECRET);
  const githubEnabled = githubClientId.length > 0 && githubClientSecret.length > 0;
  const googleClientId = trimOptionalBinding(env.GOOGLE_CLIENT_ID);
  const googleClientSecret = trimOptionalBinding(env.GOOGLE_CLIENT_SECRET);
  const googleEnabled = googleClientId.length > 0 && googleClientSecret.length > 0;
  const testMode = env.TEST_MODE === "true";
  const superadminEmails = parseSuperadminEmails(env.SUPERADMIN_EMAILS);

  // WebAuthn step-up for the web env-vault. The passkey plugin is added ONLY when
  // an RP id is configured; with it unset (the prod default today) the auth
  // surface is byte-identical to before P4 — no /api/auth/passkey/* routes.
  const webauthnRpId = trimOptionalBinding(env.WEBAUTHN_RP_ID);
  const webauthnEnabled = webauthnRpId.length > 0;
  const webauthnRpNameRaw = trimOptionalBinding(env.WEBAUTHN_RP_NAME);
  const webauthnRpName = webauthnRpNameRaw.length > 0 ? webauthnRpNameRaw : "Better Update";
  const webauthnOrigins = trimOptionalBinding(env.WEBAUTHN_ORIGINS)
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  // Registrable domain to share the session cookie across the dashboard + vault
  // sibling origins. Empty = host-only cookies (prod default, unchanged).
  const webauthnCookieDomain = trimOptionalBinding(env.WEBAUTHN_COOKIE_DOMAIN);

  return betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    // When the web env vault is enabled, its UI is served from an independent
    // origin (updates-vault.<host>) that authenticates against this worker
    // same-origin. Trust the configured WebAuthn origins so better-auth's CSRF
    // check accepts their requests; `baseURL` stays included as the canonical
    // origin. Omitted (default = [baseURL]) until the flag is set, so the prod
    // auth surface is byte-identical to before P4.
    ...(webauthnEnabled
      ? { trustedOrigins: [...new Set([env.BETTER_AUTH_URL, ...webauthnOrigins])] }
      : {}),
    disabledPaths: DISABLED_ORGANIZATION_PATHS,
    // A failed OAuth sign-in lands on our login page with `error` in the query,
    // not on Better Auth's own error page.
    onAPIError: { errorURL: `${env.BETTER_AUTH_URL}/auth/login` },
    rateLimit: { enabled: !testMode, ...authRateLimit(env) },
    database: env.DB,
    logger: testMode ? { disabled: true } : undefined,

    emailAndPassword: {
      enabled: testMode,
      password: { hash: hashPassword, verify: verifyPassword },
    },
    socialProviders: {
      ...(githubEnabled
        ? { github: { clientId: githubClientId, clientSecret: githubClientSecret } }
        : {}),
      ...(googleEnabled
        ? { google: { clientId: googleClientId, clientSecret: googleClientSecret } }
        : {}),
    },

    user: {
      fields: {
        emailVerified: "email_verified",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
      // Superadmin-approval gate. `input: false` keeps clients from setting it
      // on sign-up; new users default to unapproved and stay gated (see
      // `auth/middleware.ts`) until a superadmin approves them.
      additionalFields: {
        approved: {
          type: "boolean",
          defaultValue: false,
          input: false,
        },
      },
      validateUserInfo: ({ user, source }) => {
        if (testMode || !isUnverifiedIdentity(user, source)) {
          return undefined;
        }
        structuredLog("warn", "Sign-in refused: the provider has not verified the email", {
          provider: source.oauth?.providerId,
          action: source.action,
        });
        return {
          error: "email_not_verified",
          errorDescription:
            "Your email address is not verified at the provider. Verify it there, then sign in again.",
        };
      },
    },

    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      // How recent a sign-in must be to list sessions, start a CLI login or delete
      // an organization.
      freshAge: 60 * 60 * 24,
      additionalFields: CLI_SESSION_FIELDS,
      cookieCache: {
        enabled: true,
        maxAge: 300,
        strategy: "compact",
      },
      fields: {
        userId: "user_id",
        expiresAt: "expires_at",
        ipAddress: "ip_address",
        userAgent: "user_agent",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
    },

    account: {
      // Nothing in the product reads these tokens, so they need not sit in D1 as
      // plain text. A row written before this is rewritten at the next sign-in.
      encryptOAuthTokens: true,
      // No `trustedProviders`: a provider listed there links without a verified
      // address. A verified one links by itself.
      accountLinking: { enabled: true },
      fields: {
        userId: "user_id",
        accountId: "account_id",
        providerId: "provider_id",
        accessToken: "access_token",
        refreshToken: "refresh_token",
        idToken: "id_token",
        accessTokenExpiresAt: "access_token_expires_at",
        refreshTokenExpiresAt: "refresh_token_expires_at",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
    },

    verification: {
      fields: {
        expiresAt: "expires_at",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
    },

    secondaryStorage,

    plugins: [
      organization({
        allowUserToCreateOrganization: async (user) => userMayCreateOrganization(env, user.id),
        organizationLimit: 5,
        // Also the page length of a member list that names no limit.
        membershipLimit: MEMBER_PAGE_LIMIT,
        creatorRole: "owner",
        // `member.role` (owner | admin | member) is what the authorization gate
        // reads (auth/role-matrix.ts), and only our own endpoints may write it:
        // see DISABLED_ORGANIZATION_PATHS. Two writes stay here:
        //   - create: there is no organization to check permissions in yet, so
        //     `allowUserToCreateOrganization` is its gate.
        //   - delete: owner only, by the plugin's access control. The deletion
        //     hooks do the actual work.
        organizationHooks: {
          // Called for the owner of a new organization only: an accepted invitation
          // adds its member without it.
          beforeAddMember: async ({ organization: org }) => {
            await prepareNewOrganization(env.DB, org.id);
          },
          // Better Auth checks this when it invites, not when it accepts, and an
          // invitation can outlive the moment its recipient joined another way.
          beforeAcceptInvitation: async ({ invitation, user }) => {
            const { member } = await readSessionAccess(env.DB, {
              userId: user.id,
              organizationId: invitation.organizationId,
            });
            if (member !== null) {
              // Perhaps from an earlier try that failed after the membership was
              // stored and before its project roles were.
              await applyInvitationGrants(env.DB, {
                invitationId: invitation.id,
                organizationId: invitation.organizationId,
                memberId: member.id,
                actorEmail: user.email,
              });
              // eslint-disable-next-line functional/no-throw-statements, functional/no-promise-reject -- a hook refuses the request by throwing
              throw new APIError("CONFLICT", {
                message: "You are already a member of this organization.",
                code: "ALREADY_A_MEMBER",
                // The console opens it, as after an accept.
                organizationId: invitation.organizationId,
              });
            }
          },
          afterAcceptInvitation: async ({ invitation, member, user }) => {
            await applyAcceptedInvitation(env.DB, {
              invitationId: invitation.id,
              organizationId: invitation.organizationId,
              memberId: member.id,
              actorEmail: user.email,
            });
          },
          afterRejectInvitation: async ({ invitation }) => {
            await sweepInvitationGrants(env.DB, invitation.id);
          },
          ...organizationDeletionHooks(env),
        },
        schema: ORGANIZATION_PLUGIN_SCHEMA,
      }),
      // CLI session auth: `bearer` lets a Better Auth session token ride on the
      // `Authorization: Bearer` header (its before-hook rewrites it into the
      // session cookie so `getSession` resolves it; its after-hook surfaces the
      // token via `set-auth-token` on sign-in/verify). `cliLogin` is the
      // browser→CLI handoff: the dashboard mints a short-lived token the CLI
      // exchanges for a session of its own. See docs/specs/build/02-credential-vault.md.
      bearer(),
      cliLogin(env.DB),
      organizationApprovalGate(env.DB),
      authInputChecks(),
      memberListLimit(),
      // Global (cross-org) role + ban bookkeeping. `role: "admin"` marks a
      // superadmin who can approve users from the dashboard `/admin` page.
      // Columns: see migration 0053 (ban_reason/ban_expires/impersonated_by are
      // snake_case-mapped here).
      admin({ defaultRole: "user", adminRoles: ["admin"], schema: ADMIN_PLUGIN_SCHEMA }),
      // WebAuthn / passkey: the second factor that gates web env-vault access (P4).
      // Registered only when WEBAUTHN_RP_ID is set so the prod auth surface is
      // unchanged until the org cuts over to the browser env vault. rpID is the
      // vault origin host exactly — passkeys are used only there (step-up +
      // enrollment), so each credential is bound to that origin alone and is
      // NOT usable on the dashboard origin;
      // the `passkey` table already exists (migration 0072). See the web-vault
      // step-up handler + assert-web-env-step-up gate.
      ...(webauthnEnabled
        ? [
            passkey({
              rpID: webauthnRpId,
              rpName: webauthnRpName,
              ...(webauthnOrigins.length > 0 ? { origin: webauthnOrigins } : {}),
              schema: PASSKEY_PLUGIN_SCHEMA,
            }),
          ]
        : []),
    ],

    databaseHooks: {
      user: {
        create: {
          // eslint-disable-next-line typescript/require-await -- better-auth's create.before type requires a Promise return; the check is synchronous
          before: async (user) => ({
            data: { ...user, ...newUserAccess(user, { superadminEmails, testMode }) },
          }),
        },
      },
      session: {
        create: {
          before: async (session) => {
            // A CLI login starts in the organization of the browser session.
            if (session["activeOrganizationId"]) {
              return { data: session };
            }
            const organizationId = await findFirstMembershipOrgId(env.DB, session.userId);
            if (organizationId === null) {
              return { data: session };
            }
            return {
              data: { ...session, activeOrganizationId: organizationId },
            };
          },
        },
      },
    },

    advanced: {
      useSecureCookies: true,
      // Cloudflare always sets exactly one address here. It appends to a
      // client-sent X-Forwarded-For (the default), and Better Auth ignores a
      // header that holds several addresses.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      // D1 migrations own the schema. Left on, better-auth introspects every
      // table (sqlite_master + pragma_table_info + index_list per table) for
      // each auth instance, and auth requests wait for it.
      database: { validateSchema: false },
      // Share the session cookie across the dashboard + vault sibling origins so
      // the vault origin (which calls /api same-origin) carries the dashboard
      // session. Only when WEBAUTHN_COOKIE_DOMAIN is set — host-only otherwise, so
      // the prod cookie behaviour is byte-identical until this go-live step. The
      // cookie prefix stays `__Secure-` (not `__Host-`), so a Domain is allowed.
      ...(webauthnCookieDomain.length > 0
        ? { crossSubDomainCookies: { enabled: true, domain: webauthnCookieDomain } }
        : {}),
    },
  });
};

type Auth = ReturnType<typeof buildAuth>;

const readyAuth = new WeakMap<AuthEnv, Auth>();

/**
 * The Better Auth instance for an environment, one per isolate: building one
 * costs more than reading a session. Every option comes from `env`; nothing here
 * may hold on to a request. An instance is shared only once it has started up,
 * because in Workers a request that awaits another request's pending promise can
 * hang when that one is cancelled.
 */
export const createAuth = (env: AuthEnv): Auth => {
  const ready = readyAuth.get(env);
  if (ready) {
    return ready;
  }
  const auth = buildAuth(env);
  auth.$context.then(
    () => {
      readyAuth.set(env, auth);
    },
    // The request that built it reports the failure.
    () => undefined,
  );
  return auth;
};

/**
 * Auth instance for the env-vault step-up. `verifyPasskeyAuthentication` is a
 * sign-in: it always calls `createSession`, and a step-up must not leave that
 * extra session behind.
 */
export const createStepUpAuth = (env: AuthEnv) =>
  buildAuth(env, createReadOnlyKvSecondaryStorage(env.SESSION_KV));
