import { APIError, getAuthoritativeSessionFromCtx } from "better-auth/api";
import { Effect, Layer } from "effect";

import type { OrganizationOptions } from "better-auth/plugins";

import {
  organizationStoragePaths,
  purgeOrganizationStorage,
} from "../application/purge-organization-storage";
import { BuildRuntimeLive } from "../cloudflare/build-runtime";
import { makeCloudflareRequestContext, makeD1Session } from "../cloudflare/context";
import { CredentialArtifactsLive } from "../cloudflare/credential-artifacts";
import { WorkersCacheLive } from "../cloudflare/workers-cache";
import { structuredLog } from "../middleware/logging";
import { BundleRepoLive } from "../repositories/bundle";
import { isCliSession } from "./cli-session";

import type { OrganizationStorage } from "../application/purge-organization-storage";

// Organization delete, wired into Better Auth's `/organization/delete`. The
// plugin itself only deletes the member, invitation and organization rows, in
// three separate statements: with a project left the last one fails on its
// foreign key, after the members are already gone. So the whole delete happens
// in the before-hook, in one transaction, and the plugin's own deletes then
// match nothing. The storage purge starts there too: a later step of the plugin
// can still fail, and after that nothing else would find the files.

/**
 * Every table whose rows name an object in the credentials bucket. The objects of
 * a table are under its own name, with hyphens.
 */
export const CREDENTIAL_OBJECT_TABLES = [
  "android_upload_keystores",
  "apple_distribution_certificates",
  "apple_pass_type_certificates",
  "apple_pay_certificates",
  "apple_provisioning_profiles",
  "apple_push_certificates",
  "apple_push_keys",
  "asc_api_keys",
  "google_service_account_keys",
] as const;

const readOrganizationStorage = async (
  db: D1Database,
  organizationId: string,
): Promise<OrganizationStorage> => {
  const [projects, ...credentials] = await db.batch<{ value: string }>([
    db
      .prepare(`SELECT "id" AS "value" FROM "projects" WHERE "organization_id" = ?`)
      .bind(organizationId),
    ...CREDENTIAL_OBJECT_TABLES.map((table) =>
      db
        .prepare(`SELECT "r2_key" AS "value" FROM "${table}" WHERE "organization_id" = ?`)
        .bind(organizationId),
    ),
  ]);
  return {
    organizationId,
    projectIds: (projects?.results ?? []).map((row) => row.value),
    credentialKeys: credentials.flatMap((result) => result.results.map((row) => row.value)),
    credentialPrefixes: CREDENTIAL_OBJECT_TABLES.map(
      (table) => `${table.replaceAll("_", "-")}/${organizationId}/`,
    ),
  };
};

// Projects and what hangs off a branch have no cascade from the organization, so
// they go first, in foreign-key order. Projects also have to precede the
// organization because an iOS bundle configuration holds its Apple team with
// RESTRICT. Devices go before the Apple teams, which would cascade first: losing
// its team, a device registered under two teams breaks the unique index on
// (organization, team, identifier). Everything else cascades from the organization
// row.
const deleteOrganizationRows = async (db: D1Database, organizationId: string): Promise<void> => {
  const projects = `SELECT "id" FROM "projects" WHERE "organization_id" = ?`;
  const branches = `SELECT "id" FROM "branches" WHERE "project_id" IN (${projects})`;
  const updates = `SELECT "id" FROM "updates" WHERE "branch_id" IN (${branches})`;
  await db.batch(
    [
      `UPDATE "channels" SET "cache_version" = "cache_version" + 1 WHERE "project_id" IN (${projects})`,
      `DELETE FROM "update_assets" WHERE "update_id" IN (${updates})`,
      `DELETE FROM "updates" WHERE "branch_id" IN (${branches})`,
      `DELETE FROM "channels" WHERE "project_id" IN (${projects})`,
      `DELETE FROM "branches" WHERE "project_id" IN (${projects})`,
      `DELETE FROM "projects" WHERE "organization_id" = ?`,
      `DELETE FROM "devices" WHERE "organization_id" = ?`,
      `DELETE FROM "organization" WHERE "id" = ?`,
    ].map((sql) => db.prepare(sql).bind(organizationId)),
  );
};

type DeleteOutcome = "deleted" | "unchanged" | "unknown";

/**
 * Delete the rows and say what became of them. A failed batch changed nothing, but
 * an error can also mean that only its answer was lost.
 */
const tryDeleteOrganizationRows = async (
  db: D1Database,
  organizationId: string,
): Promise<{ readonly outcome: DeleteOutcome; readonly error?: unknown }> => {
  // eslint-disable-next-line functional/no-try-statements -- a failed batch must answer what it changed
  try {
    await deleteOrganizationRows(db, organizationId);
    return { outcome: "deleted" };
  } catch (error) {
    const outcome = await db
      .prepare(`SELECT 1 FROM "organization" WHERE "id" = ?`)
      .bind(organizationId)
      .first()
      .then(
        (row): DeleteOutcome => (row === null ? "deleted" : "unchanged"),
        (): DeleteOutcome => "unknown",
      );
    return { outcome, error };
  }
};

/** Whether a session is recent enough for an action that cannot be undone. */
export const isSessionFresh = (
  createdAt: Date | string,
  freshAgeSeconds: number,
  now: number,
): boolean => now - new Date(createdAt).getTime() < freshAgeSeconds * 1000;

const PurgeLive = Layer.mergeAll(
  BuildRuntimeLive,
  BundleRepoLive,
  CredentialArtifactsLive,
  WorkersCacheLive,
);

type OrganizationHooks = NonNullable<OrganizationOptions["organizationHooks"]>;
type DeletionHooks = Required<Pick<OrganizationHooks, "beforeDeleteOrganization">>;

// The auth instance outlives a request, so the hooks find the execution context
// of theirs through the request object.
const executionContexts = new WeakMap<Request, ExecutionContext>();

export const rememberExecutionContext = (request: Request, ctx: ExecutionContext): void => {
  executionContexts.set(request, ctx);
};

export const organizationDeletionHooks = (env: Env): DeletionHooks => {
  /** Purge after the response, in the execution context of the request. */
  const startStoragePurge = (request: Request | undefined, storage: OrganizationStorage): void => {
    const reportLeftOver = (remaining: readonly string[]) => {
      if (remaining.length > 0) {
        structuredLog("error", "Deleted organization left objects in storage", {
          organizationId: storage.organizationId,
          remaining,
        });
      }
    };
    const ctx = request && executionContexts.get(request);
    if (!request || !ctx) {
      reportLeftOver(organizationStoragePaths(storage));
      return;
    }
    ctx.waitUntil(
      Effect.runPromise(
        purgeOrganizationStorage(storage).pipe(
          Effect.map(reportLeftOver),
          Effect.provide(PurgeLive),
          Effect.provideContext(
            makeCloudflareRequestContext(env, ctx, request, makeD1Session(env)),
          ),
        ),
      ),
    );
  };

  return {
    beforeDeleteOrganization: async ({ organization, user }, endpoint) => {
      // Read again from KV: the signed cookie cache still names a session five
      // minutes after its sign-out. KV itself can lag by up to a minute.
      const session = endpoint ? await getAuthoritativeSessionFromCtx(endpoint) : null;
      if (session && isCliSession(session.session)) {
        // eslint-disable-next-line functional/no-throw-statements, functional/no-promise-reject -- a hook refuses the request by throwing
        throw new APIError("FORBIDDEN", {
          code: "BROWSER_SIGN_IN_REQUIRED",
          message: "A CLI login cannot delete an organization. Use the web console.",
        });
      }
      if (
        !endpoint ||
        !session ||
        !isSessionFresh(
          session.session.createdAt,
          endpoint.context.sessionConfig.freshAge,
          Date.now(),
        )
      ) {
        // eslint-disable-next-line functional/no-throw-statements, functional/no-promise-reject -- a hook refuses the request by throwing
        throw new APIError("FORBIDDEN", {
          code: "SESSION_NOT_FRESH",
          message:
            "Deleting an organization needs a sign-in from the last 24 hours. Sign in again, then delete it.",
        });
      }

      const storage = await readOrganizationStorage(env.DB, organization.id);
      // The organization's audit log is deleted with it, so the record of who
      // deleted what, and of the objects to clean up, is kept in the logs.
      structuredLog("warn", "Deleting organization", {
        organizationId: organization.id,
        actorUserId: user.id,
        projectCount: storage.projectIds.length,
        projectIds: storage.projectIds,
        credentialKeys: storage.credentialKeys,
      });

      const { outcome, error } = await tryDeleteOrganizationRows(env.DB, organization.id);
      if (outcome !== "deleted") {
        structuredLog("error", "Organization delete failed", {
          organizationId: organization.id,
          outcome,
          error: error instanceof Error ? error.message : String(error),
          // Perhaps nothing points at these any more.
          ...(outcome === "unknown" ? { storage: organizationStoragePaths(storage) } : {}),
        });
        // eslint-disable-next-line functional/no-throw-statements, functional/no-promise-reject -- a hook stops the delete by throwing
        throw new APIError("INTERNAL_SERVER_ERROR", {
          code: "ORGANIZATION_DELETE_FAILED",
          message:
            outcome === "unchanged"
              ? "The organization was not deleted and nothing was changed. If it holds a lot of data, delete its largest projects first, then try again."
              : "The database did not answer, so the organization may or may not be deleted. Reload the page to see whether it is still there.",
        });
      }
      startStoragePurge(endpoint.request, storage);
    },
  };
};
