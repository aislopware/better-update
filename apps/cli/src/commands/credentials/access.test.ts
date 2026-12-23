import { it } from "@effect/vitest";
import { Effect } from "effect";

import { makeOrg, runCredentials } from "../../../tests/helpers/vault-org";
import { environmentsCommand } from "../environments";
import { accessCommand } from "./access";
import { accountCommand } from "./account";
import { deviceCommand } from "./device";
import { envVaultCommand } from "./env-vault";

const mocks = vi.hoisted(() => ({ promptPassword: vi.fn<() => string>() }));

vi.mock(import("../../lib/prompts"), async (importOriginal) => ({
  ...(await importOriginal()),
  promptPassword: () => Effect.sync(() => mocks.promptPassword()),
}));

const setup = Effect.gen(function* () {
  const org = yield* makeOrg;
  const { admin, laptop, robot, recovery } = org.members;
  yield* org.setVault("credentials", [admin, laptop, robot, recovery]);
  yield* org.setVault("env", [admin, laptop, robot, recovery]);
  return org;
});

describe("access revoke", () => {
  it.effect("locks the recipient out of both vaults and emits one envelope", () =>
    Effect.gen(function* () {
      const org = yield* setup;
      const { laptop, admin, recovery } = org.members;
      const result = yield* runCredentials(org, accessCommand, ["revoke", laptop.id, "--yes"]);

      expect(result.exitCode).toBe(0);
      expect(result.envelopes).toMatchObject([
        { ok: true, data: { envRevoked: true, vaultVersion: 2, envVaultVersion: 2 } },
      ]);
      expect(yield* org.opens("credentials", laptop.identity)).toBe(false);
      expect(yield* org.opens("env", laptop.identity)).toBe(false);
      expect(yield* org.opens("credentials", admin.identity)).toBe(true);
      expect(yield* org.opens("env", recovery.identity)).toBe(true);
    }),
  );

  it.effect("reports a failed env half, and a second run finishes it", () =>
    Effect.gen(function* () {
      const org = yield* setup;
      const { laptop } = org.members;
      org.state.failing.add("env.rotate");
      const first = yield* runCredentials(org, accessCommand, ["revoke", laptop.id, "--yes"]);

      expect(first.exitCode).toBe(1);
      expect(first.envelopes).toMatchObject([
        { ok: false, data: { vaultVersion: 2, envRevoked: false } },
      ]);
      expect(yield* org.opens("credentials", laptop.identity)).toBe(false);
      expect(yield* org.opens("env", laptop.identity)).toBe(true);

      org.state.failing.clear();
      const second = yield* runCredentials(org, accessCommand, ["revoke", laptop.id, "--yes"]);
      expect(second.exitCode).toBe(0);
      expect(second.envelopes).toMatchObject([{ ok: true, data: { envRevoked: true } }]);
      expect(yield* org.opens("env", laptop.identity)).toBe(false);
      expect(org.state.vaults.credentials?.version).toBe(2);
    }),
  );

  it.effect("refuses the last recovery key, also when only the env vault still has it", () =>
    Effect.gen(function* () {
      const org = yield* setup;
      const { admin, orphan, recovery } = org.members;
      yield* org.setVault("credentials", [admin, orphan]);
      const result = yield* runCredentials(org, accessCommand, ["revoke", recovery.id, "--yes"]);

      expect(result.exitCode).toBe(2);
      expect(result.envelopes[0]?.error?.message).toContain("recovery rotate");
      expect(org.state.vaults.env?.version).toBe(1);
    }),
  );
});

describe("access recover", () => {
  it.effect("restores both vaults although a newer recovery key was left registered", () =>
    Effect.gen(function* () {
      const org = yield* setup;
      const { laptop, recovery, robot } = org.members;
      yield* org.setVault("credentials", [laptop, recovery]);
      yield* org.setVault("env", [laptop, recovery]);
      const result = yield* runCredentials(
        org,
        accessCommand,
        ["recover", "--key", recovery.identity.privateKey],
        { as: robot.identity },
      );

      expect(result.envelopes).toMatchObject([
        { ok: true, data: { recovered: true, envRecovered: true, keyId: robot.id } },
      ]);
      expect(yield* org.opens("credentials", robot.identity)).toBe(true);
      expect(yield* org.opens("env", robot.identity)).toBe(true);
    }),
  );

  it.effect("recovers the one vault the key still opens and says so", () =>
    Effect.gen(function* () {
      const org = yield* setup;
      const { admin, laptop, orphan, recovery } = org.members;
      yield* org.setVault("credentials", [laptop, orphan]);
      yield* org.setVault("env", [laptop, recovery]);
      const result = yield* runCredentials(
        org,
        accessCommand,
        ["recover", "--key", recovery.identity.privateKey],
        { json: false },
      );

      expect(result.exitCode).toBe(0);
      expect(result.stderr.join("\n")).toContain("does not open the credentials vault");
      expect(yield* org.opens("credentials", admin.identity)).toBe(false);
      expect(yield* org.opens("env", admin.identity)).toBe(true);
    }),
  );

  it.effect("finishes the env vault on a rerun when the first run could not", () =>
    Effect.gen(function* () {
      const org = yield* setup;
      const { admin, recovery } = org.members;
      yield* org.setVault("credentials", [recovery]);
      yield* org.setVault("env", [recovery]);
      const args = ["recover", "--key", recovery.identity.privateKey];
      org.state.failing.add("env.addWrap");
      const first = yield* runCredentials(org, accessCommand, args);
      expect(first.exitCode).toBe(1);
      expect(first.envelopes).toMatchObject([
        { ok: false, data: { recovered: true, envRecovered: false } },
      ]);

      org.state.failing.clear();
      const second = yield* runCredentials(org, accessCommand, args);
      expect(second.exitCode).toBe(0);
      expect(yield* org.opens("env", admin.identity)).toBe(true);
    }),
  );

  it.effect.each([
    ["a malformed key", "AGE-SECRET-KEY-nope", "not a valid recovery private key"],
    ["the key of a device", undefined, "not a recovery key"],
  ] as const)("refuses %s", ([, key, message]) =>
    Effect.gen(function* () {
      const org = yield* setup;
      const result = yield* runCredentials(org, accessCommand, [
        "recover",
        "--key",
        key ?? org.members.laptop.identity.privateKey,
      ]);
      expect(result.exitCode).toBe(2);
      expect(result.envelopes[0]?.error?.message).toContain(message);
    }),
  );

  it.effect("reads the key from a hidden prompt", () =>
    Effect.gen(function* () {
      const org = yield* setup;
      mocks.promptPassword.mockReturnValueOnce(` ${org.members.recovery.identity.privateKey}\n`);
      const result = yield* runCredentials(org, accessCommand, ["recover"]);
      expect(result.exitCode).toBe(0);
      expect(mocks.promptPassword).toHaveBeenCalledTimes(1);
    }),
  );
});

describe("access recovery rotate", () => {
  it.effect("replaces the recovery key in both vaults", () =>
    Effect.gen(function* () {
      const org = yield* setup;
      const { recovery, laptop } = org.members;
      const result = yield* runCredentials(org, accessCommand, ["recovery", "rotate", "--yes"]);

      expect(result.envelopes).toMatchObject([
        { ok: true, data: { vaultVersion: 2, envRotated: true, envVaultVersion: 2 } },
      ]);
      const fresh = { privateKey: result.envelopes[0]?.data.privateKey as string };
      for (const vault of ["credentials", "env"] as const) {
        expect(yield* org.opens(vault, recovery.identity)).toBe(false);
        expect(yield* org.opens(vault, fresh)).toBe(true);
        expect(yield* org.opens(vault, laptop.identity)).toBe(true);
      }
    }),
  );

  it.effect("registers no key when the confirmation or an unlock fails", () =>
    Effect.gen(function* () {
      const org = yield* setup;
      const { laptop, recovery } = org.members;
      const unconfirmed = yield* runCredentials(org, accessCommand, ["recovery", "rotate"]);
      expect(unconfirmed.exitCode).toBe(2);

      // This device is in the credentials vault only.
      yield* org.setVault("env", [laptop, recovery]);
      const locked = yield* runCredentials(org, accessCommand, ["recovery", "rotate", "--yes"]);
      expect(locked.exitCode).toBe(2);
      expect(locked.envelopes[0]?.error?.message).toContain("env-vault recipient");

      expect(org.state.calls).not.toContain("keys.register");
      expect(org.state.vaults.credentials?.version).toBe(1);
    }),
  );

  it.effect("still hands out the new key when the env vault cannot be rotated", () =>
    Effect.gen(function* () {
      const org = yield* setup;
      org.state.failing.add("env.rotate");
      const result = yield* runCredentials(org, accessCommand, ["recovery", "rotate", "--yes"]);

      expect(result.exitCode).toBe(1);
      expect(result.envelopes).toMatchObject([{ ok: false, data: { envRotated: false } }]);
      expect(
        yield* org.opens("credentials", {
          privateKey: result.envelopes[0]?.data.privateKey as string,
        }),
      ).toBe(true);
      expect(yield* org.opens("env", org.members.recovery.identity)).toBe(true);
    }),
  );
});

describe("one JSON envelope per vault command", () => {
  it.effect.each([
    ["rotate", accessCommand, ["rotate", "--yes"], { vaultVersion: 2, recipients: 4 }],
    [
      "grant",
      accessCommand,
      ["grant", "key-laptop", "--yes"],
      { granted: true, alreadyGranted: true, envGranted: true },
    ],
    [
      "device link",
      deviceCommand,
      ["link", "key-laptop", "--yes"],
      { linked: true, alreadyLinked: true, envLinked: true, recipient: { id: "key-laptop" } },
    ],
    ["env-vault status", envVaultCommand, ["status"], { vaultExists: true, cutOver: true }],
  ] as const)("%s", ([, command, args, data]) =>
    Effect.gen(function* () {
      const org = yield* setup;
      const result = yield* runCredentials(org, command, args);
      expect(result.envelopes).toHaveLength(1);
      expect(result.envelopes).toMatchObject([{ ok: true, data }]);
    }),
  );

  it.effect("account link, also for a key that is linked already", () =>
    Effect.gen(function* () {
      const org = yield* setup;
      const own = {
        id: "account-1",
        fingerprint: "SHA256:example",
        agePublicKey: org.members.laptop.identity.publicKey,
        createdAt: "2026-01-01T00:00:00Z",
      };
      const api = {
        ...org.api,
        accountKeys: { getMe: () => Effect.succeed(own) },
      } as unknown as typeof org.api;
      const linked = [];
      for (let run = 0; run < 2; run += 1) {
        const result = yield* runCredentials({ ...org, api }, accountCommand, ["link"]);
        expect(result.envelopes).toHaveLength(1);
        linked.push(result.envelopes[0]?.data.alreadyLinked);
      }
      expect(linked).toStrictEqual([false, true]);

      const shown = yield* runCredentials({ ...org, api }, accountCommand, ["show"]);
      expect(shown.envelopes).toMatchObject([{ ok: true, data: { enrolled: true } }]);
    }),
  );

  it.effect("environments list and create", () =>
    Effect.gen(function* () {
      const org = yield* makeOrg;
      const environment = { name: "qa", isBuiltin: false, createdAt: "2026-01-01T00:00:00Z" };
      const api = {
        environments: {
          list: () => Effect.succeed({ items: [environment] }),
          create: () => Effect.succeed(environment),
        },
      } as unknown as typeof org.api;
      const listed = yield* runCredentials({ ...org, api }, environmentsCommand, ["list"]);
      expect(listed.envelopes).toMatchObject([{ ok: true, data: [environment] }]);
      const created = yield* runCredentials({ ...org, api }, environmentsCommand, ["create", "qa"]);
      expect(created.envelopes).toMatchObject([{ ok: true, data: environment }]);
    }),
  );

  it.effect("grants a new recipient in both vaults", () =>
    Effect.gen(function* () {
      const org = yield* setup;
      const { admin, laptop, recovery } = org.members;
      yield* org.setVault("credentials", [admin, recovery]);
      yield* org.setVault("env", [admin, recovery]);
      const result = yield* runCredentials(org, accessCommand, ["grant", laptop.id, "--yes"]);
      expect(result.envelopes).toMatchObject([
        { ok: true, data: { alreadyGranted: false, envGranted: true } },
      ]);
      expect(yield* org.opens("credentials", laptop.identity)).toBe(true);
      expect(yield* org.opens("env", laptop.identity)).toBe(true);
    }),
  );
});
