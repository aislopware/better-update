import { AuthContext, Authentication, Forbidden, Unauthorized } from "@better-update/api";
import { toDbNull } from "@better-update/type-guards";
import { isAPIError } from "better-auth/api";
import { Effect, Layer, Redacted } from "effect";
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http";

import type { unhandled } from "effect/Types";

import { createAuth } from "../auth";
import { cloudflareEnv } from "../cloudflare/context";
import { CryptoServiceLive } from "../cloudflare/crypto-service";
import { AuthMetaRepo, AuthMetaRepoLive } from "../repositories/auth-meta";
import { ProjectMemberRepo, ProjectMemberRepoLive } from "../repositories/project-members";
import { RobotAccountRepo, RobotAccountRepoLive } from "../repositories/robot-accounts";
import { isCliSession } from "./cli-session";
import { ROBOT_BEARER_PREFIX } from "./constants";
import { roleIsOwner } from "./owner";

import type { OrgRole, ProjectRole } from "../models";
import type { AuthContextShape } from "./context";

// RobotAccountRepoLive needs CryptoService to construct itself, which merging
// alone doesn't wire up — Layer.provide feeds CryptoServiceLive's output in.
const ROBOT_LAYERS = RobotAccountRepoLive.pipe(Layer.provide(CryptoServiceLive));

// ── Helpers ────────────────────────────────────────────────────────

export const toStandardHeaders = (headers: Readonly<Record<string, string | undefined>>): Headers =>
  Object.entries(headers).reduce((result, [key, value]) => {
    if (value !== undefined) {
      result.set(key, value);
    }
    return result;
  }, new Headers());

// The org ladder position (GITLAB-RBAC-SPEC §1) from the raw better-auth
// `member.role` string. Only these three values mean anything; any legacy
// spelling degrades to plain "member" (fail closed).
export const toOrgRole = (role: string | null | undefined): OrgRole => {
  if (typeof role === "string" && roleIsOwner(role)) {
    return "owner";
  }
  return role === "admin" ? "admin" : "member";
};

// Resolve the member's project_member rows ONCE per request. Owner/admin
// skip the query entirely — they are implicit maintainers everywhere
// (role-matrix.ts), so their rows (if any) are irrelevant. Robots never go
// through here: their single project role rides the robot_account row.
export const resolveProjectRoles = (params: {
  readonly organizationId: string;
  readonly orgRole: OrgRole;
  readonly memberId: string;
}): Effect.Effect<Readonly<Record<string, ProjectRole>>, never, ProjectMemberRepo> =>
  params.orgRole === "member"
    ? ProjectMemberRepo.pipe(
        Effect.flatMap((repo) =>
          repo.rolesForPrincipal({
            organizationId: params.organizationId,
            principalType: "member",
            principalId: params.memberId,
          }),
        ),
      )
    : Effect.succeed({});

// ── Sessions ──────────────────────────────────────────────────────

const SESSION_COOKIE_PREFIX = "__Secure-better-auth.session_";
const SESSION_TOKEN_COOKIE = `${SESSION_COOKIE_PREFIX}token`;
const DONT_REMEMBER_COOKIE = "__Secure-better-auth.dont_remember";

const LOGIN_REFUSED_MESSAGE =
  "This login is no longer accepted. Run `better-update login`. In CI, use a robot token (BETTER_UPDATE_ROBOT).";

/**
 * How a session token arrived. Each kind names the only header Better Auth gets
 * to see, so the kind that was checked is the kind that signed in: given both, a
 * bearer token it cannot verify falls back to the cookie.
 */
type SessionCredential =
  | { readonly transport: "bearer"; readonly token: string }
  | { readonly transport: "cookie"; readonly cookie: string | null };

const credentialHeaders = (credential: SessionCredential): Headers => {
  if (credential.transport === "bearer") {
    return new Headers({ authorization: `Bearer ${credential.token}` });
  }
  // `session_token` and its signed five-minute cache, `session_data`. The cache
  // also carries a switch of organization over until every KV location shows it.
  // `dont_remember` is a signed flag, not a credential: without it Better Auth
  // renews a session that must stay short, such as an impersonation, to seven days.
  const cookies = credential.cookie
    ?.split(";")
    .map((pair) => pair.trim())
    .filter(
      (pair) =>
        pair.startsWith(SESSION_COOKIE_PREFIX) || pair.startsWith(`${DONT_REMEMBER_COOKIE}=`),
    );
  return new Headers(cookies ? { cookie: cookies.join("; ") } : {});
};

/**
 * Whether Better Auth refused the session, rather than failed to read it. It
 * answers `null` for an unknown or expired one and a 4xx for one that ends during
 * the call; every other rejection is a KV or D1 failure, which must not tell a
 * client to sign in again.
 */
export const isSessionRefusal = (cause: unknown): boolean =>
  isAPIError(cause) && cause.statusCode < 500;

const readSession = (credential: SessionCredential, options: { readonly refresh: boolean }) =>
  Effect.gen(function* () {
    const env = yield* cloudflareEnv;
    const refused = new Unauthorized({
      message: credential.transport === "bearer" ? LOGIN_REFUSED_MESSAGE : "Invalid session",
    });
    const getSession = (refresh: boolean) =>
      Effect.tryPromise({
        try: async () =>
          createAuth(env).api.getSession({
            headers: credentialHeaders(credential),
            query: { disableRefresh: !refresh },
            returnHeaders: true,
          }),
        catch: (cause) => cause,
      });
    const result = yield* getSession(options.refresh).pipe(
      // Requests that arrive together renew the same KV keys, and KV rejects all
      // but one write a second. The session is good without the renewal, which the
      // next request does.
      Effect.catch((error) =>
        options.refresh && !isSessionRefusal(error) ? getSession(false) : Effect.fail(error),
      ),
      Effect.catch((error) => (isSessionRefusal(error) ? Effect.fail(refused) : Effect.die(error))),
    );
    if (!result.response) {
      return yield* refused;
    }
    const { session, user } = result.response;
    // Only a CLI login may arrive as a bearer. Better Auth takes any session
    // token that way, a stolen browser cookie included.
    if (credential.transport === "bearer" && !isCliSession(session)) {
      return yield* refused;
    }
    return {
      session,
      user,
      sessionCookie: toDbNull(
        result.headers
          .getSetCookie()
          .find((cookie) => cookie.startsWith(`${SESSION_TOKEN_COOKIE}=`)),
      ),
    };
  });

interface ResolvedActor {
  readonly actor: AuthContextShape;
  /** A renewed `session_token` cookie to hand to the browser. */
  readonly sessionCookie: string | null;
}

const resolveSession = (credential: SessionCredential, options: { readonly refresh: boolean }) =>
  Effect.gen(function* () {
    const { session, user, sessionCookie } = yield* readSession(credential, options);

    const orgId = toDbNull(session.activeOrganizationId);
    const access = yield* AuthMetaRepo.pipe(
      Effect.flatMap((repo) => repo.findSessionAccess({ userId: user.id, organizationId: orgId })),
      Effect.provide(AuthMetaRepoLive),
    );

    // From here the credential is good, so a refusal is a 403: clients answer a
    // 401 by asking for a new login, which would not help.

    // Dev-phase gate: the user must be approved by a superadmin (superadmins are
    // implicitly allowed). Checked before the active-org requirement so
    // unapproved users are blocked uniformly, with or without an organization.
    if (!access.approved && !access.isSuperadmin) {
      return yield* new Forbidden({
        message: "Account pending superadmin approval",
      });
    }
    if (!orgId) {
      return yield* new Forbidden({
        message: "No active organization selected",
      });
    }
    if (!access.member) {
      return yield* new Forbidden({
        message: "Not a member of the active organization",
      });
    }

    const orgRole = toOrgRole(access.member.role);
    const projectRoles = yield* resolveProjectRoles({
      organizationId: orgId,
      orgRole,
      memberId: access.member.id,
    }).pipe(Effect.provide(ProjectMemberRepoLive));

    return {
      sessionCookie: credential.transport === "cookie" ? sessionCookie : null,
      actor: {
        userId: user.id,
        organizationId: orgId,
        memberId: access.member.id,
        role: access.member.role,
        orgRole,
        isOwner: orgRole === "owner",
        projectRoles,
        source: "session",
        transport: credential.transport,
        cliSession: credential.transport === "bearer",
        sessionId: session.id,
        actorEmail: user.email,
        isSuperadmin: access.isSuperadmin,
        robotId: null,
      },
    } as const satisfies ResolvedActor;
  });

// ── Robots ────────────────────────────────────────────────────────

const resolveRobot = (plaintext: string) =>
  Effect.gen(function* () {
    const robotAccountRepo = yield* RobotAccountRepo;
    const verified = yield* robotAccountRepo.verifyBearer({ plaintext });
    if (verified === null) {
      return yield* new Unauthorized({ message: "Invalid robot bearer secret" });
    }

    // A robot is PROJECT-scoped (GITLAB-RBAC-SPEC §1b, v2): its whole grant
    // is the single (projectId → role) entry carried on the robot row.
    // Org-level: plain member — a robot can do exactly what a human with
    // that one membership row could, plus nothing org-administrative.
    // verifyBearer resolves the single (projectId → role) grant.
    return {
      sessionCookie: null,
      actor: {
        userId: null,
        organizationId: verified.organizationId,
        memberId: null,
        role: null,
        orgRole: "member",
        isOwner: false,
        projectRoles: { [verified.projectId]: verified.role },
        source: "robot",
        transport: "bearer",
        cliSession: false,
        sessionId: null,
        // Attribution: the audit trail must distinguish WHICH robot acted, so the
        // actor label carries the robot's name and `robotId` its stable id.
        actorEmail: `robot:${verified.name}`,
        isSuperadmin: false,
        robotId: verified.id,
      },
    } as const satisfies ResolvedActor;
  }).pipe(Effect.provide(ROBOT_LAYERS));

// ── Resolver ──────────────────────────────────────────────────────

const BEARER_PATTERN = /^bearer +(?<token>\S.*)$/iu;

const readBearer = (headers: Headers): string | undefined => {
  const authorization = headers.get("authorization");
  return authorization === null
    ? undefined
    : BEARER_PATTERN.exec(authorization)?.groups?.["token"]?.trim();
};

/**
 * Who sent a request, by its headers alone: a robot, a CLI login (both bearer
 * tokens) or a browser session (cookie). A bearer token decides by itself, and
 * its refusal is the answer even when a session cookie came along. Shared by the
 * management API and the raw routes beside it, so the approval, organization and
 * membership checks cannot drift apart.
 *
 * `refresh: false` for a caller that cannot return the renewed cookie: a renewal
 * the browser never sees uses up the one it would have got.
 */
export const resolveActor = (
  headers: Headers,
  options: { readonly refresh: boolean },
): Effect.Effect<ResolvedActor, Forbidden | Unauthorized> => {
  const token = readBearer(headers);
  if (token === undefined) {
    return resolveSession({ transport: "cookie", cookie: headers.get("cookie") }, options);
  }
  return token.startsWith(ROBOT_BEARER_PREFIX)
    ? resolveRobot(token)
    : resolveSession({ transport: "bearer", token }, options);
};

// ── Layer ──────────────────────────────────────────────────────────

const authenticate = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const { actor, sessionCookie } = yield* resolveActor(toStandardHeaders(request.headers), {
    refresh: true,
  });
  if (sessionCookie !== null) {
    // Better Auth renews a session once a day and expects the browser to get the
    // cookie with the new lifetime. Only `session_token`: a late response that
    // also carried `session_data` could undo a switch of organization. Set just
    // before sending, so an error response carries it too.
    yield* HttpEffect.appendPreResponseHandler((_request, response) =>
      Effect.succeed(HttpServerResponse.setHeader(response, "set-cookie", sessionCookie)),
    );
  }
  return actor;
});

// v4 security middleware WRAPS the endpoint instead of just returning a context:
// each scheme receives the endpoint's response effect plus its decoded
// credential, and is responsible for providing the service it declares
// (`provides: AuthContext`). Effect tries the schemes in order and answers with
// the last error. The bearer scheme fails on an empty token to pass the request
// on; the cookie scheme resolves from the headers again, so a refused bearer
// keeps its own message and is never retried as a cookie.
type SecuredEndpoint = Effect.Effect<HttpServerResponse.HttpServerResponse, unhandled, AuthContext>;

const provideActor = (endpoint: SecuredEndpoint) =>
  authenticate.pipe(Effect.flatMap((actor) => Effect.provideService(endpoint, AuthContext, actor)));

export const AuthenticationLive = Layer.succeed(Authentication, {
  bearer: (endpoint, { credential }: { readonly credential: Redacted.Redacted }) =>
    Redacted.value(credential).length === 0
      ? Effect.fail(new Unauthorized({ message: "Missing bearer token" }))
      : provideActor(endpoint),
  cookie: (endpoint) => provideActor(endpoint),
});
