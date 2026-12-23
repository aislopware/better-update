import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { Forbidden } from "../errors";
import { ChannelRepo } from "../repositories/channels";
import { ProtectedEnvironmentRepo } from "../repositories/protected-environments";
import { assertBranchWriteAccess } from "./branch-access";
import { AuthContext } from "./context";

import type { ChannelRepository } from "../repositories/channels";
import type { ProtectedEnvironmentRepository } from "../repositories/protected-environments";
import type { AuthContextShape } from "./context";

const developer: AuthContextShape = {
  userId: "u1",
  organizationId: "org-1",
  memberId: "m1",
  role: "member",
  orgRole: "member",
  isOwner: false,
  projectRoles: { projA: "developer" },
  source: "session",
  transport: "cookie",
  cliSession: false,
  sessionId: "sess-test",
  actorEmail: "dev@example.com",
  isSuperadmin: false,
  robotId: null,
};

const branch = { projectId: "projA", name: "feature-x", id: "branch-1" };

/** Publishes to a branch that `channels` serve, in an organization that protects `protectedNames`. */
const publish = (params: {
  readonly actor?: Partial<AuthContextShape>;
  readonly target?: { readonly projectId: string; readonly name: string; readonly id?: string };
  readonly channels: readonly string[];
  readonly protectedNames: readonly string[];
}) =>
  assertBranchWriteAccess("update", "create", params.target ?? branch).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(AuthContext, { ...developer, ...params.actor }),
        Layer.succeed(ChannelRepo, {
          listNamesReachingBranch: () => Effect.succeed(params.channels),
        } as unknown as ChannelRepository),
        Layer.succeed(ProtectedEnvironmentRepo, {
          listByOrg: () => Effect.succeed(new Set(params.protectedNames)),
          isProtected: (input: { readonly environment: string }) =>
            Effect.succeed(params.protectedNames.includes(input.environment)),
        } as unknown as ProtectedEnvironmentRepository),
      ),
    ),
  );

describe(assertBranchWriteAccess, () => {
  it.effect("lets a developer write to a branch that only open channels serve", () =>
    Effect.gen(function* () {
      yield* publish({ channels: ["preview"], protectedNames: ["production"] });
      yield* publish({ channels: ["production"], protectedNames: [] });
    }),
  );

  it.effect("refuses a developer when a protected channel serves the branch, and names it", () =>
    Effect.gen(function* () {
      const one = yield* Effect.flip(
        publish({ channels: ["preview", "production"], protectedNames: ["production"] }),
      );
      expect(one).toBeInstanceOf(Forbidden);
      expect(one.message).toContain('served by protected channel "production"');

      const two = yield* Effect.flip(
        publish({ channels: ["beta", "production"], protectedNames: ["beta", "production"] }),
      );
      expect(two.message).toContain('protected channels "beta", "production"');
    }),
  );

  it.effect("lets a maintainer, an owner and a superadmin through", () =>
    Effect.gen(function* () {
      const served = { channels: ["production"], protectedNames: ["production"] };
      yield* publish({ ...served, actor: { projectRoles: { projA: "maintainer" } } });
      yield* publish({ ...served, actor: { projectRoles: {}, isOwner: true, orgRole: "owner" } });
      yield* publish({ ...served, actor: { projectRoles: {}, isSuperadmin: true } });
    }),
  );

  it.effect("judges a branch that does not exist yet by its name alone", () =>
    Effect.gen(function* () {
      const served = { channels: ["production"], protectedNames: ["production"] };
      yield* publish({ ...served, target: { projectId: "projA", name: "feature-x" } });
      const refused = yield* Effect.flip(
        publish({ ...served, target: { projectId: "projA", name: "production" } }),
      );
      expect(refused).toBeInstanceOf(Forbidden);
    }),
  );
});
