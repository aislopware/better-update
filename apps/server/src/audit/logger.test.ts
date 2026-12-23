import { it } from "@effect/vitest";
import { Effect, Exit } from "effect";

import { AuthContext } from "../auth/context";
import { AuditLogRepo } from "../repositories/audit-logs";
import { logAudit, logSecretAccess } from "./logger";

import type { AuthContextShape } from "../auth/context";
import type { AuditLogRepository } from "../repositories/audit-logs";

const actor: AuthContextShape = {
  userId: "u1",
  organizationId: "org-1",
  memberId: "m1",
  role: "owner",
  orgRole: "owner",
  isOwner: true,
  projectRoles: {},
  source: "session",
  transport: "cookie",
  cliSession: false,
  sessionId: "sess-test",
  actorEmail: "owner@example.com",
  isSuperadmin: false,
  robotId: null,
};

type Entry = Parameters<AuditLogRepository["insert"]>[0];

/** Record `project.delete` in a database whose first `failures` inserts fail. */
const record = (log: typeof logAudit | typeof logSecretAccess, failures: number) =>
  Effect.gen(function* () {
    const tried: Entry[] = [];
    const exit = yield* log({
      action: "project.delete",
      resourceType: "project",
      resourceId: "project-1",
      metadata: { name: "App" },
    }).pipe(
      Effect.provideService(AuthContext, actor),
      Effect.provideService(
        AuditLogRepo,
        AuditLogRepo.of({
          insert: (entry) =>
            Effect.suspend(() => {
              tried.push(entry);
              return tried.length > failures
                ? Effect.void
                : Effect.die(new Error("D1_ERROR: overloaded"));
            }),
          list: () => Effect.die("unused"),
        }),
      ),
      Effect.exit,
    );
    return { tried, isSuccess: Exit.isSuccess(exit) };
  });

describe("audit entries", () => {
  const logged = vi.spyOn(console, "error");

  beforeEach(() => {
    logged.mockReset();
  });

  afterAll(() => {
    logged.mockRestore();
  });

  it.effect("tries the same entry once more", () =>
    Effect.gen(function* () {
      const { tried, isSuccess } = yield* record(logAudit, 1);
      expect(isSuccess).toBe(true);
      expect(tried).toHaveLength(2);
      expect(tried[1]).toStrictEqual(tried[0]);
      expect(logged).not.toHaveBeenCalled();
    }),
  );

  it.effect("logs the whole entry, and does not fail, when it cannot be stored", () =>
    Effect.gen(function* () {
      const { tried, isSuccess } = yield* record(logAudit, 2);
      expect(isSuccess).toBe(true);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(logged.mock.calls[0]?.[0]))).toMatchObject({
        message: "Audit entry not stored",
        entry: tried[0],
        cause: expect.stringContaining("D1_ERROR: overloaded"),
      });
    }),
  );

  it.effect("fails before a secret is handed out without a record", () =>
    Effect.gen(function* () {
      const { isSuccess } = yield* record(logSecretAccess, 1);
      expect(isSuccess).toBe(false);
    }),
  );
});
