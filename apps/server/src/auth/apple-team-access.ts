// Apple-team-scoped authorization helpers for the credential handlers
// (authz-models.ts "APPLE-TEAM axis", GITLAB-RBAC-SPEC §1a/§3b). Credential
// rows store the INTERNAL `apple_teams.id`; these helpers enforce the v2
// binding gate: the required rank (base CREDENTIAL_RULES rank, raised to
// maintainer when the credential is protected) must be held on SOME project
// the TEAM is bound to — an unbound team is admin-only. Bindings CASCADE
// from the team; the protected flag does NOT: an existing credential is
// gated by its OWN `is_protected` only. The TEAM's flag gates team-level
// interactions instead — creating credentials under the team
// (assertAppleCredentialCreate), team visibility, and devices — and is
// snapshotted onto new child rows at creation time. Team-less credentials
// (issuer-only ASC keys) are created protected and bind individually
// (`ascApiKey` rows).

import { Effect } from "effect";

import { Forbidden } from "../errors";
import { AppleTeamRepo } from "../repositories/apple-teams";
import { ProjectCredentialBindingRepo } from "../repositories/project-credential-bindings";
import { bindingHint, sharedCredentialDeleteDenied } from "./binding-hint";
import { CurrentActor } from "./current-actor";
import {
  boundCredentialAllowed,
  CREDENTIAL_RULES,
  credentialRequiredRank,
  effectiveProjectRole,
  projectRoleAtLeast,
} from "./role-matrix";

import type { Action, CurrentActor as CurrentActorModel, ProjectRole } from "../models";

// Base rank for an apple-credential action (spec §2, org table). Unlisted
// actions fail closed at maintainer.
const baseRank = (action: Action): ProjectRole =>
  CREDENTIAL_RULES[`appleCredential:${action}`] ?? "maintainer";

const holdsCredentialRank = (
  ctx: CurrentActorModel,
  action: Action,
  isProtected: boolean,
  boundProjectIds: readonly string[],
): boolean =>
  ctx.isSuperadmin ||
  ctx.isOwner ||
  boundCredentialAllowed(
    ctx,
    boundProjectIds,
    credentialRequiredRank(baseRank(action), isProtected),
  );

// `binding` names the row an admin would bind (team, or the team-less ASC
// key itself); omitted when the caller has no concrete resource in hand.
const credentialDenied = (
  action: Action,
  isProtected: boolean,
  binding?: { readonly resourceType: "appleTeam" | "ascApiKey"; readonly resourceId: string },
) => {
  const requirement = isProtected
    ? "this credential is protected (requires the Maintainer role on a project it is bound to)"
    : "requires access via a project this credential is bound to";
  const hint =
    binding === undefined ? "" : `; ${bindingHint(binding.resourceType, binding.resourceId)}`;
  return new Forbidden({
    message: `Insufficient permission: appleCredential:${action} — ${requirement}${hint}`,
  });
};

// The row an admin would bind to lift the denial: the team, or (team-less)
// the ASC key itself. Undefined when neither is known.
const bindingRefOf = (params: {
  readonly appleTeamRowId: string | null;
  readonly ascApiKeyId?: string | undefined;
}):
  | { readonly resourceType: "appleTeam" | "ascApiKey"; readonly resourceId: string }
  | undefined => {
  if (params.appleTeamRowId !== null) {
    return { resourceType: "appleTeam", resourceId: params.appleTeamRowId };
  }
  if (params.ascApiKeyId !== undefined) {
    return { resourceType: "ascApiKey", resourceId: params.ascApiKeyId };
  }
  return undefined;
};

const bindingRepoBoundIds = (params: {
  readonly organizationId: string;
  readonly resourceType: "appleTeam" | "ascApiKey";
  readonly resourceId: string;
}) => ProjectCredentialBindingRepo.pipe(Effect.flatMap((repo) => repo.boundProjectIds(params)));

// Binding set of a credential row: its team's (cascade) or, for team-less
// ASC keys, its own. Team-less rows without a key id resolve to [] (unbound
// = admin-only).
const resolveBoundProjectIds = (params: {
  readonly organizationId: string;
  readonly appleTeamRowId: string | null;
  readonly ascApiKeyId: string | undefined;
}) => {
  if (params.appleTeamRowId !== null) {
    return bindingRepoBoundIds({
      organizationId: params.organizationId,
      resourceType: "appleTeam",
      resourceId: params.appleTeamRowId,
    });
  }
  if (params.ascApiKeyId === undefined) {
    return Effect.succeed<readonly string[]>([]);
  }
  return bindingRepoBoundIds({
    organizationId: params.organizationId,
    resourceType: "ascApiKey",
    resourceId: params.ascApiKeyId,
  });
};

/**
 * Whether the actor can see/interact with an Apple TEAM row (the teams
 * list): a protected team is a maintainer-level surface — its own flag does
 * not gate existing child credentials, which carry their own. `team === null`
 * = the team-less bucket (treated protected; pass the ASC key's OWN binding
 * set). Pure — per-object credential gates stay on
 * {@link assertAppleCredentialAccess}.
 */
export const canReadAppleTeamCredentials = (
  ctx: CurrentActorModel,
  team: { readonly isProtected: boolean } | null,
  boundProjectIds: readonly string[],
): boolean =>
  holdsCredentialRank(ctx, "read", team === null ? true : team.isProtected, boundProjectIds);

/**
 * Filter credential rows down to the ones the actor can read under the v2
 * binding gate. `teamRowIdOf` returns the row's INTERNAL `apple_teams.id`
 * (or `null` for team-less credentials); `itemProtectedOf` the row's OWN
 * protected flag — the only one that gates existing rows (the team's flag
 * gates team-level interactions, not its children). Teams + bindings are
 * loaded once per call; each row is evaluated against its own flag and its
 * team's bound projects. A dangling team reference hides the row (fail
 * closed). Team-less rows are admin-only UNLESS `teamlessBindingIdOf`
 * supplies their own `ascApiKey` binding id (only the ASC key handler does).
 */
export const filterByAppleTeamRead = <T>(
  items: readonly T[],
  teamRowIdOf: (item: T) => string | null,
  itemProtectedOf: (item: T) => boolean,
  opts?: { readonly teamlessBindingIdOf?: (item: T) => string },
) =>
  Effect.gen(function* () {
    const ctx = yield* CurrentActor;
    if (ctx.isSuperadmin || ctx.isOwner || ctx.orgRole === "admin") {
      return items;
    }
    const teamRepo = yield* AppleTeamRepo;
    const bindings = yield* ProjectCredentialBindingRepo;
    const { organizationId } = ctx;
    const teamlessBindingIdOf = opts?.teamlessBindingIdOf;
    const [teams, teamBindings, ascKeyBindings] = yield* Effect.all(
      [
        teamRepo.listByOrg({ organizationId }),
        bindings.boundProjectIdsByResource({ organizationId, resourceType: "appleTeam" }),
        teamlessBindingIdOf === undefined
          ? Effect.succeed<Readonly<Record<string, readonly string[]>>>({})
          : bindings.boundProjectIdsByResource({ organizationId, resourceType: "ascApiKey" }),
      ],
      { concurrency: "unbounded" },
    );
    const teamRowIds = new Set(teams.map((team) => team.id));
    return items.filter((item) => {
      const rowId = teamRowIdOf(item);
      if (rowId === null) {
        // Team-less bucket: the row's own flag governs, bound per ASC key row.
        const bound =
          teamlessBindingIdOf === undefined
            ? []
            : (ascKeyBindings[teamlessBindingIdOf(item)] ?? []);
        return holdsCredentialRank(ctx, "read", itemProtectedOf(item), bound);
      }
      if (!teamRowIds.has(rowId)) {
        return false;
      }
      return holdsCredentialRank(ctx, "read", itemProtectedOf(item), teamBindings[rowId] ?? []);
    });
  });

/**
 * Per-object gate for an EXISTING credential: resolve the row's bindings
 * (cascading from its team) and enforce the (protected-aware) bound-rank
 * ladder. `credentialIsProtected` is the row's OWN flag — the team's flag
 * does not raise the gate here; it only guards team-level interactions like
 * creating new credentials ({@link assertAppleCredentialCreate}). A credential
 * whose binding covers all projects is only deleted by an admin.
 * Owner/superadmin/org-admin skip the lookups — the gate would bypass
 * anyway. For TEAM-LESS ASC keys pass `ascApiKeyId` so their own binding set
 * applies; other team-less rows are admin-only.
 */
export const assertAppleCredentialAccess = (params: {
  readonly action: Action;
  readonly appleTeamRowId: string | null;
  readonly credentialIsProtected: boolean;
  readonly ascApiKeyId?: string | undefined;
}) =>
  Effect.gen(function* () {
    const ctx = yield* CurrentActor;
    if (ctx.isSuperadmin || ctx.isOwner || ctx.orgRole === "admin") {
      return;
    }
    const isProtected = params.credentialIsProtected;
    const binding = bindingRefOf(params);
    const bound = yield* resolveBoundProjectIds({
      organizationId: ctx.organizationId,
      appleTeamRowId: params.appleTeamRowId,
      ascApiKeyId: params.ascApiKeyId,
    });
    if (!holdsCredentialRank(ctx, params.action, isProtected, bound)) {
      return yield* credentialDenied(params.action, isProtected, binding);
    }
    if (params.action === "delete" && binding !== undefined) {
      const repo = yield* ProjectCredentialBindingRepo;
      const allProjects = yield* repo.findAllProjectsBinding({
        organizationId: ctx.organizationId,
        ...binding,
      });
      if (allProjects !== null) {
        return yield* sharedCredentialDeleteDenied("appleCredential");
      }
    }
  });

/**
 * Devices ride their team's binding (spec §1a): required rank = the
 * `device:*` base (developer), raised to maintainer when the team is
 * protected, held on some project the team is bound to. Team-less devices
 * are org-admin-only (nothing to bind).
 */
export const assertDeviceAccess = (params: {
  readonly action: Action;
  readonly appleTeamRowId: string | null;
}) =>
  Effect.gen(function* () {
    const ctx = yield* CurrentActor;
    if (ctx.isSuperadmin || ctx.isOwner || ctx.orgRole === "admin") {
      return;
    }
    if (params.appleTeamRowId === null) {
      return yield* new Forbidden({
        message: `Insufficient permission: device:${params.action} — devices without an Apple team are org-admin-only`,
      });
    }
    const deviceDenied = new Forbidden({
      message: `Insufficient permission: device:${params.action} — requires access via a project the device's Apple team is bound to; ${bindingHint("appleTeam", params.appleTeamRowId)}`,
    });
    const team = yield* (yield* AppleTeamRepo).findById({ id: params.appleTeamRowId });
    const bound = yield* bindingRepoBoundIds({
      organizationId: ctx.organizationId,
      resourceType: "appleTeam",
      resourceId: params.appleTeamRowId,
    });
    const required = credentialRequiredRank(
      CREDENTIAL_RULES[`device:${params.action}`] ?? "maintainer",
      team.isProtected,
    );
    if (!boundCredentialAllowed(ctx, bound, required)) {
      return yield* deviceDenied;
    }
  });

/**
 * Team row ids whose credentials/devices the actor may READ — `"all"` for
 * admin-tier actors, otherwise the concrete (possibly empty) id list. Backs
 * server-side list scoping (devices).
 */
export const readableAppleTeamRowIds = Effect.gen(function* () {
  const ctx = yield* CurrentActor;
  if (ctx.isSuperadmin || ctx.isOwner || ctx.orgRole === "admin") {
    return "all" as const;
  }
  const teams = yield* (yield* AppleTeamRepo).listByOrg({
    organizationId: ctx.organizationId,
  });
  const teamBindings = yield* ProjectCredentialBindingRepo.pipe(
    Effect.flatMap((repo) =>
      repo.boundProjectIdsByResource({
        organizationId: ctx.organizationId,
        resourceType: "appleTeam",
      }),
    ),
  );
  return teams
    .filter((team) =>
      boundCredentialAllowed(
        ctx,
        teamBindings[team.id] ?? [],
        credentialRequiredRank(CREDENTIAL_RULES["device:read"] ?? "maintainer", team.isProtected),
      ),
    )
    .map((team) => team.id);
});

/**
 * Gate for creating a credential under an Apple team (10-char identifier
 * from the upload payload; absent = team-less, always protected). Runs
 * BEFORE the team row is upserted, so unauthorized uploads cannot create
 * team rows as a side effect. v2 semantics (spec §1a):
 *
 * - Existing team: the base create rank on some project the team is BOUND
 *   to (protected team ⇒ maintainer). A `projectId` outside the binding set
 *   is refused for non-admins — binding a pre-existing team to a new
 *   project is org-admin work.
 * - New team / team-less key: requires `projectId` + Maintainer there (the
 *   auto-bind path) — non-admins cannot create unbound credentials.
 *
 * Admin/owner/superadmin always pass. The handler binds AFTER the insert
 * whenever `projectId` was provided (idempotent for already-bound teams).
 */
export const assertAppleCredentialCreate = (params: {
  readonly appleTeamIdentifier: string | null | undefined;
  readonly projectId?: string | undefined;
}) =>
  Effect.gen(function* () {
    const ctx = yield* CurrentActor;
    if (ctx.isSuperadmin || ctx.isOwner || ctx.orgRole === "admin") {
      return;
    }

    const requireMaintainerAutoBind = Effect.gen(function* () {
      if (
        params.projectId === undefined ||
        !projectRoleAtLeast(effectiveProjectRole(ctx, params.projectId), "maintainer")
      ) {
        return yield* new Forbidden({
          message:
            "Creating a new credential requires the Maintainer role on the target project (pass projectId) or org admin",
        });
      }
    });

    const identifier = params.appleTeamIdentifier;
    if (typeof identifier !== "string") {
      // Team-less ASC key: always protected, bound to the project it is
      // created for.
      return yield* requireMaintainerAutoBind;
    }

    const team = yield* Effect.gen(function* () {
      const repo = yield* AppleTeamRepo;
      return yield* repo.findByAppleTeamId({
        organizationId: ctx.organizationId,
        appleTeamId: identifier,
      });
    }).pipe(Effect.catchTag("NotFound", () => Effect.succeed(null)));

    if (team === null) {
      // Unknown team = about to be created by this upload ⇒ auto-bind path.
      return yield* requireMaintainerAutoBind;
    }

    const bound = yield* bindingRepoBoundIds({
      organizationId: ctx.organizationId,
      resourceType: "appleTeam",
      resourceId: team.id,
    });
    if (params.projectId !== undefined && !bound.includes(params.projectId)) {
      return yield* new Forbidden({
        message: `This Apple team is not bound to project ${params.projectId} — ${bindingHint("appleTeam", team.id, params.projectId)}`,
      });
    }
    if (!holdsCredentialRank(ctx, "create", team.isProtected, bound)) {
      return yield* credentialDenied("create", team.isProtected, {
        resourceType: "appleTeam",
        resourceId: team.id,
      });
    }
  });
