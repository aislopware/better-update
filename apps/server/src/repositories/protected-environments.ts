import { Context, Effect, Layer } from "effect";

import { d1Batch, kyselyDb } from "../cloudflare/db";
import { NotFound } from "../errors";
import { d1WithConstraintCheck } from "./d1-helpers";
import { environmentNameOrNull } from "./environments";

// -- Port ------------------------------------------------------------------
// Protected environments (docs/specs/authz/ROLES-CAPABILITIES-SPEC.md §2d).
// Presence of a row = the environment name is protected in that org. Works for
// built-in (virtual) and custom environment names alike.

export interface ProtectedEnvironmentRepository {
  readonly listByOrg: (params: {
    readonly organizationId: string;
  }) => Effect.Effect<ReadonlySet<string>>;

  /**
   * Idempotent: protecting an already-protected environment is a no-op. Fails with
   * NotFound when the environment is renamed or deleted meanwhile.
   */
  readonly protect: (params: {
    readonly organizationId: string;
    readonly environment: string;
    readonly createdAt: string;
  }) => Effect.Effect<void, NotFound>;

  /** Idempotent: unprotecting deletes the row if present. NotFound as in `protect`. */
  readonly unprotect: (params: {
    readonly organizationId: string;
    readonly environment: string;
  }) => Effect.Effect<void, NotFound>;
}

export class ProtectedEnvironmentRepo extends Context.Service<
  ProtectedEnvironmentRepo,
  ProtectedEnvironmentRepository
>()("api/ProtectedEnvironmentRepo") {}

// -- D1 Adapter ------------------------------------------------------------

const environmentNotFound = () => new NotFound({ message: "Environment not found" });

export const ProtectedEnvironmentRepoLive = Layer.succeed(ProtectedEnvironmentRepo, {
  listByOrg: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const rows = yield* Effect.promise(async () =>
        db
          .selectFrom("protected_environment")
          .select("environment")
          .where("organization_id", "=", params.organizationId)
          .execute(),
      );
      return new Set(rows.map((row) => row.environment));
    }),

  protect: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      yield* d1WithConstraintCheck(
        async () =>
          db
            .insertInto("protected_environment")
            .values({
              organization_id: params.organizationId,
              environment: environmentNameOrNull(db, {
                organizationId: params.organizationId,
                name: params.environment,
              }),
              created_at: params.createdAt,
            })
            .onConflict((oc) => oc.doNothing())
            .execute(),
        (failure) =>
          failure.includes("NOT NULL constraint failed: protected_environment.environment")
            ? "Environment not found"
            : undefined,
      ).pipe(Effect.mapError(environmentNotFound));
    }),

  unprotect: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      // A rename takes the protection along, so the delete alone would find nothing
      // and leave the environment protected under its new name.
      const [, [current]] = yield* d1Batch([
        db
          .deleteFrom("protected_environment")
          .where("organization_id", "=", params.organizationId)
          .where("environment", "=", params.environment),
        db.selectNoFrom(
          environmentNameOrNull(db, {
            organizationId: params.organizationId,
            name: params.environment,
          }).as("name"),
        ),
      ]);
      if (!current?.name) {
        return yield* environmentNotFound();
      }
    }),
});
