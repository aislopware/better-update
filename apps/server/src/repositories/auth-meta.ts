import { toDbNull } from "@better-update/type-guards";
import { Context, Effect, Layer } from "effect";

import { readSessionAccess } from "../auth/memberships";
import { cloudflareEnv } from "../cloudflare/context";
import { kyselyDb } from "../cloudflare/db";

import type { SessionAccess } from "../auth/memberships";

export interface AuthMetaUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
}

export interface AuthMetaOrganization {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
}

export interface AuthMetaRepository {
  readonly findUserById: (id: string) => Effect.Effect<AuthMetaUser | null>;
  readonly findOrganizationById: (id: string) => Effect.Effect<AuthMetaOrganization | null>;
  /** Account state and membership of the active organization, for the auth middleware. */
  readonly findSessionAccess: (params: {
    readonly userId: string;
    readonly organizationId: string | null;
  }) => Effect.Effect<SessionAccess>;
}

export class AuthMetaRepo extends Context.Service<AuthMetaRepo, AuthMetaRepository>()(
  "server/AuthMetaRepo",
) {}

export const AuthMetaRepoLive = Layer.succeed(AuthMetaRepo, {
  findUserById: (id: string) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("user")
          .select(["id", "name", "email"])
          .where("id", "=", id)
          .executeTakeFirst(),
      );
      return toDbNull(row);
    }),
  findOrganizationById: (id: string) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("organization")
          .select(["id", "name", "slug"])
          .where("id", "=", id)
          .executeTakeFirst(),
      );
      return toDbNull(row);
    }),
  findSessionAccess: (params) =>
    Effect.gen(function* () {
      const env = yield* cloudflareEnv;
      return yield* Effect.promise(async () => readSessionAccess(env.DB, params));
    }),
});
