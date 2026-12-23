import { it } from "@effect/vitest";
import { Effect, Exit } from "effect";

import { AuthContext } from "../auth/context";
import { AuditLogRepo } from "../repositories/audit-logs";
import { OrgVaultRepo } from "../repositories/org-vault";
import { reconcileVaultAccess } from "./reconcile-vault-access";

import type { AuthContextShape } from "../auth/context";
import type { OrgVaultRepository } from "../repositories/org-vault";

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

const unused = () => Effect.die("unused");

/** Run the reconcile over stub repositories; returns its exit and the audited metadata. */
const reconcile = (stub: {
  readonly vault: Partial<OrgVaultRepository>;
  readonly audit?: Effect.Effect<void>;
}) =>
  Effect.gen(function* () {
    const audited: (string | null)[] = [];
    const exit = yield* reconcileVaultAccess({ organizationId: "org-1", reason: "test" }).pipe(
      Effect.provideService(AuthContext, actor),
      Effect.provideService(
        OrgVaultRepo,
        OrgVaultRepo.of({
          getVault: unused,
          bootstrap: unused,
          findWrap: unused,
          addWrap: unused,
          listWraps: unused,
          listCredentialRefs: unused,
          listCredentialDeks: unused,
          rotate: unused,
          dropDeviceWrapsForUser: unused,
          dropRevokedMachineWraps: () => Effect.succeed([]),
          findRecipientOwner: unused,
          listRecipientOwners: unused,
          ...stub.vault,
        }),
      ),
      Effect.provideService(
        AuditLogRepo,
        AuditLogRepo.of({
          insert: ({ metadata }) =>
            stub.audit ??
            Effect.sync(() => {
              audited.push(metadata);
            }),
          list: unused,
        }),
      ),
      Effect.exit,
    );
    return { exit, audited };
  });

const formerMember = {
  userId: "u2",
  memberRole: null,
  userRole: null,
  projectRoles: [],
} as const;

describe(reconcileVaultAccess, () => {
  const logged = vi.spyOn(console, "error");

  beforeEach(() => {
    logged.mockReset();
  });

  afterAll(() => {
    logged.mockRestore();
  });

  it.effect("drops and audits only the people without access", () =>
    Effect.gen(function* () {
      const dropped: string[] = [];
      const { exit, audited } = yield* reconcile({
        vault: {
          listRecipientOwners: () =>
            Effect.succeed([
              formerMember,
              { ...formerMember, userId: "u3", memberRole: "member", projectRoles: ["developer"] },
              { ...formerMember, userId: "u4", memberRole: "member", projectRoles: ["reporter"] },
              { ...formerMember, userId: "u5", memberRole: "member", userRole: "admin" },
            ]),
          dropDeviceWrapsForUser: ({ userId }) =>
            Effect.sync(() => {
              dropped.push(userId);
              return [`key-of-${userId}`];
            }),
        },
      });
      expect(Exit.isSuccess(exit)).toBe(true);
      expect(dropped).toStrictEqual(["u2", "u4"]);
      expect(audited).toStrictEqual([
        JSON.stringify({ reason: "test", droppedUserIds: ["u2", "u4"], rotationPending: true }),
      ]);
      expect(logged).not.toHaveBeenCalled();
    }),
  );

  it.effect("drops the others when the drop of one person fails", () =>
    Effect.gen(function* () {
      const { exit, audited } = yield* reconcile({
        vault: {
          listRecipientOwners: () =>
            Effect.succeed([formerMember, { ...formerMember, userId: "u3" }]),
          dropDeviceWrapsForUser: ({ userId }) =>
            userId === "u2"
              ? Effect.die(new Error("D1_ERROR: overloaded"))
              : Effect.succeed([`key-of-${userId}`]),
        },
      });
      expect(Exit.isSuccess(exit)).toBe(true);
      expect(audited).toStrictEqual([
        JSON.stringify({ reason: "test", droppedUserIds: ["u3"], rotationPending: true }),
      ]);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(logged.mock.calls[0]?.[0]).toContain('"userId":"u2"');
    }),
  );

  it.effect("audits the revoked machine keys that still held a wrap", () =>
    Effect.gen(function* () {
      const { audited } = yield* reconcile({
        vault: {
          listRecipientOwners: () => Effect.succeed([]),
          dropRevokedMachineWraps: () => Effect.succeed(["machine-key"]),
        },
      });
      expect(audited).toStrictEqual([
        JSON.stringify({
          reason: "test",
          droppedMachineKeyIds: ["machine-key"],
          rotationPending: true,
        }),
      ]);
    }),
  );

  it.effect("logs a database error instead of failing the caller", () =>
    Effect.gen(function* () {
      const { exit } = yield* reconcile({
        vault: { listRecipientOwners: () => Effect.die(new Error("D1_ERROR: overloaded")) },
      });
      expect(Exit.isSuccess(exit)).toBe(true);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(logged.mock.calls[0]?.[0]).toContain("D1_ERROR: overloaded");
      expect(logged.mock.calls[0]?.[0]).toContain('"organizationId":"org-1"');
    }),
  );

  it.effect("does the same when the audit entry cannot be written", () =>
    Effect.gen(function* () {
      const { exit } = yield* reconcile({
        vault: {
          listRecipientOwners: () => Effect.succeed([formerMember]),
          dropDeviceWrapsForUser: () => Effect.succeed(["key"]),
        },
        audit: Effect.die(new Error("D1_ERROR: overloaded")),
      });
      expect(Exit.isSuccess(exit)).toBe(true);
      expect(logged).toHaveBeenCalledTimes(1);
    }),
  );
});
