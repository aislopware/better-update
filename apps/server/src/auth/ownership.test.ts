import { it } from "@effect/vitest";
import { Effect } from "effect";

import { NotFound } from "../errors";
import { ProjectRepo } from "../repositories/projects";
import { AuthContext } from "./context";
import { assertOrgOwnership, assertProjectOwnership } from "./ownership";

const provideAuth = (organizationId: string) =>
  Effect.provideService(AuthContext, {
    userId: "test-user",
    organizationId,
    memberId: "test-member",
    role: "owner",
    orgRole: "owner",
    isOwner: true,
    projectRoles: {},
    source: "session",
    transport: "cookie",
    cliSession: false,
    sessionId: "sess-test",
    actorEmail: "test@example.com",
    isSuperadmin: false,
    robotId: null,
  });

describe(assertOrgOwnership, () => {
  it.effect("succeeds when org IDs match", () =>
    assertOrgOwnership("org-1").pipe(provideAuth("org-1")),
  );

  it.effect("fails with NotFound when org IDs differ", () =>
    Effect.gen(function* () {
      expect.assertions(1);
      const error = yield* assertOrgOwnership("org-other").pipe(provideAuth("org-1"), Effect.flip);
      expect(error).toMatchObject({ _tag: "NotFound", message: "Resource not found" });
    }),
  );

  it.effect("names the resource as its repository does, to prevent enumeration", () =>
    Effect.gen(function* () {
      expect.assertions(1);
      const error = yield* assertOrgOwnership("org-other", "Branch").pipe(
        provideAuth("org-1"),
        Effect.flip,
      );
      expect(error.message).toBe("Branch not found");
    }),
  );
});

const mockProjectRepo = (orgId: string | null) =>
  Effect.provideService(ProjectRepo, {
    insertWithDefaults: () => Effect.void,
    findByOrg: () => Effect.succeed({ items: [], total: 0 }),
    findById: () => Effect.fail(new NotFound({ message: "Not found" })),
    findByIdWithStats: () => Effect.fail(new NotFound({ message: "Not found" })),
    findBySlug: () => Effect.fail(new NotFound({ message: "Not found" })),
    findBySlugWithStats: () => Effect.fail(new NotFound({ message: "Not found" })),
    findByIds: () => Effect.succeed(new Map()),
    listAllIds: () => Effect.succeed([]),
    findOrgIdById: () =>
      orgId === null
        ? Effect.fail(new NotFound({ message: "Project not found" }))
        : Effect.succeed(orgId),
    updateName: () => Effect.void,
    updateLogoUrl: () => Effect.void,
    delete: () => Effect.succeed({ droppedMachineKeyIds: [] }),
    findArchivedAt: () => Effect.succeed(null),
    setArchived: () => Effect.void,
    bumpLastActivity: () => Effect.void,
    bumpLastActivityByBranch: () => Effect.void,
  });

describe(assertProjectOwnership, () => {
  it.effect("succeeds when project exists and belongs to caller's org", () =>
    assertProjectOwnership("project-1").pipe(mockProjectRepo("org-1"), provideAuth("org-1")),
  );

  it.effect("fails with NotFound when project doesn't exist", () =>
    Effect.gen(function* () {
      expect.assertions(1);
      const error = yield* assertProjectOwnership("missing").pipe(
        mockProjectRepo(null),
        provideAuth("org-1"),
        Effect.flip,
      );
      expect(error).toMatchObject({ _tag: "NotFound", message: "Project not found" });
    }),
  );

  it.effect("fails with the same NotFound when project belongs to different org", () =>
    Effect.gen(function* () {
      expect.assertions(1);
      const error = yield* assertProjectOwnership("project-1").pipe(
        mockProjectRepo("org-other"),
        provideAuth("org-1"),
        Effect.flip,
      );
      expect(error).toMatchObject({
        _tag: "NotFound",
        message: "Project not found",
      });
    }),
  );
});
