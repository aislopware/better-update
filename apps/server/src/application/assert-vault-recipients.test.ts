import { it } from "@effect/vitest";
import { Effect, Result } from "effect";

import { MemberRepo } from "../repositories/member-repo";
import { UserEncryptionKeyRepo } from "../repositories/user-encryption-keys";
import {
  assertRecipientsEligible,
  assertRotationRecipients,
  resolveRecipient,
} from "./assert-vault-recipients";

import type { VaultRecipientKey } from "../repositories/user-encryption-keys";

const ORG = "org-1";

const orgKey = (id: string, overrides?: Partial<VaultRecipientKey>): VaultRecipientKey => ({
  id,
  kind: "recovery",
  ownerUserId: null,
  organizationId: ORG,
  revoked: false,
  ...overrides,
});
const userKey = (id: string, overrides?: Partial<VaultRecipientKey>): VaultRecipientKey => ({
  id,
  kind: "device",
  ownerUserId: "user-member",
  organizationId: null,
  revoked: false,
  ...overrides,
});

const KEYS = [
  orgKey("recovery"),
  orgKey("recovery-revoked", { revoked: true }),
  orgKey("recovery-foreign", { organizationId: "org-2" }),
  orgKey("machine", { kind: "machine" }),
  userKey("device"),
  userKey("device-revoked", { revoked: true }),
  userKey("device-gone", { ownerUserId: "user-gone" }),
  userKey("account", { kind: "account" }),
  userKey("account-gone", { kind: "account", ownerUserId: "user-gone" }),
];

const unused = () => Effect.die("unused");

const keyRepo = UserEncryptionKeyRepo.of({
  insert: unused,
  findById: unused,
  findVaultRecipients: ({ ids }) => Effect.succeed(KEYS.filter((key) => ids.includes(key.id))),
  listForActor: unused,
  listGrantable: unused,
  touchLastUsed: unused,
});

const memberRepo = MemberRepo.of({
  findOrgId: unused,
  findInOrg: unused,
  releaseOwner: unused,
  remove: unused,
  updateRole: unused,
  listByOrg: () => Effect.succeed([{ id: "member-1", role: "owner", userId: "user-member" }]),
});

/** The tag of the failure, or `null` when the check passed. */
const refusal = <Success, Failure extends { readonly _tag: string }>(
  effect: Effect.Effect<Success, Failure, UserEncryptionKeyRepo | MemberRepo>,
) =>
  effect.pipe(
    Effect.provideService(UserEncryptionKeyRepo, keyRepo),
    Effect.provideService(MemberRepo, memberRepo),
    Effect.result,
    Effect.map((result) => (Result.isFailure(result) ? result.failure._tag : null)),
  );

const eligible = (...recipientIds: readonly string[]) =>
  refusal(
    assertRecipientsEligible({
      organizationId: ORG,
      recipients: recipientIds.map((recipientId) => ({ recipientId })),
    }),
  );

describe(assertRecipientsEligible, () => {
  it.effect("accepts live keys of the org and of its members", () =>
    Effect.gen(function* () {
      expect(yield* eligible("recovery", "machine", "device", "account")).toBeNull();
    }),
  );

  it.effect.each([
    ["an unknown key", "nope", "NotFound"],
    ["a revoked org key", "recovery-revoked", "BadRequest"],
    ["a revoked device", "device-revoked", "BadRequest"],
    ["another org's key", "recovery-foreign", "NotFound"],
    ["the device of a removed member", "device-gone", "BadRequest"],
    ["the account key of a removed member", "account-gone", "BadRequest"],
  ] as const)("refuses %s", ([, recipientId, tag]) =>
    Effect.gen(function* () {
      expect(yield* eligible("recovery", recipientId)).toBe(tag);
    }),
  );

  it.effect("refuses a device passed off as the recovery key", () =>
    Effect.gen(function* () {
      const recipients = [{ recipientKind: "recovery", recipientId: "device" }] as const;
      expect(yield* refusal(assertRecipientsEligible({ organizationId: ORG, recipients }))).toBe(
        "NotFound",
      );
    }),
  );
});

describe(resolveRecipient, () => {
  it.effect("answers NotFound when the key is of another kind than claimed, or another org's", () =>
    Effect.gen(function* () {
      const resolved = (recipientKind: "account" | "device" | "recovery", recipientId: string) =>
        refusal(resolveRecipient(ORG, { recipientKind, recipientId }));
      expect(yield* resolved("account", "device")).toBe("NotFound");
      expect(yield* resolved("recovery", "recovery-foreign")).toBe("NotFound");
      expect(yield* resolved("device", "device")).toBeNull();
    }),
  );
});

describe(assertRotationRecipients, () => {
  const rotation = (recipientIds: readonly string[], holderIds: readonly string[]) =>
    refusal(
      assertRotationRecipients({
        organizationId: ORG,
        recipients: recipientIds.map((recipientId) => ({ recipientId })),
        holders: holderIds.map((recipientId) => ({ recipientId })),
      }),
    );

  it.effect("keeps current holders and admits a new recovery key", () =>
    Effect.gen(function* () {
      expect(yield* rotation(["recovery", "device"], ["device", "machine"])).toBeNull();
    }),
  );

  it.effect("refuses a recipient that lost its wrap, member or not", () =>
    Effect.gen(function* () {
      expect(yield* rotation(["recovery", "device-gone"], ["recovery"])).toBe("Conflict");
      expect(yield* rotation(["recovery", "device"], ["recovery"])).toBe("Conflict");
      expect(yield* rotation(["recovery", "machine"], ["recovery"])).toBe("Conflict");
    }),
  );

  it.effect("needs a recovery key that works", () =>
    Effect.gen(function* () {
      expect(yield* rotation(["device"], ["device"])).toBe("BadRequest");
      expect(yield* rotation(["device", "recovery-revoked"], ["device"])).toBe("Conflict");
      expect(yield* rotation(["device", "recovery-revoked"], ["device", "recovery-revoked"])).toBe(
        "BadRequest",
      );
      expect(yield* rotation(["device", "recovery-foreign"], ["device"])).toBe("Conflict");
    }),
  );

  it.effect("never keeps a key of another org, even one that holds a wrap", () =>
    Effect.gen(function* () {
      const wrapped = ["recovery", "recovery-foreign"];
      expect(yield* rotation(wrapped, wrapped)).toBe("Conflict");
    }),
  );

  it.effect("does not take an env recipient's kind from the client", () =>
    Effect.gen(function* () {
      const device = { recipientKind: "device", recipientId: "device" } as const;
      expect(
        yield* refusal(
          assertRotationRecipients({
            organizationId: ORG,
            recipients: [device, { recipientKind: "recovery", recipientId: "device" }],
            holders: [device],
          }),
        ),
      ).toBe("Conflict");
    }),
  );
});
