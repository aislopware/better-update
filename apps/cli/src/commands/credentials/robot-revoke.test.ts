import { it } from "@effect/vitest";
import { Effect } from "effect";

import { makeOrg, runCredentials } from "../../../tests/helpers/vault-org";
import { InteractiveMode } from "../../lib/interactive-mode";
import { accessCommand } from "./access";
import { robotCommand } from "./robot";

const mocks = vi.hoisted(() => ({ promptConfirm: vi.fn<(message: string) => boolean>() }));

// Only a run with prompts gets the mocked answer; the others keep the real refusal.
vi.mock(import("../../lib/prompts"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    promptConfirm: (message, options) =>
      Effect.gen(function* () {
        const { allow } = yield* InteractiveMode;
        return allow ? mocks.promptConfirm(message) : yield* actual.promptConfirm(message, options);
      }),
  };
});

type Org = Effect.Success<typeof makeOrg>;

const setup = Effect.gen(function* () {
  const org = yield* makeOrg;
  const { admin, laptop, robot, recovery } = org.members;
  yield* org.setVault("credentials", [admin, laptop, robot, recovery]);
  yield* org.setVault("env", [admin, robot, recovery]);
  return org;
});

const REVOKE = ["revoke", "robot-1", "--yes"];

describe("robot revoke", () => {
  it.effect.each([
    ["drops the wraps of a deleted robot", true],
    ["leaves them in place", false],
  ] as const)("kills the bearer first and rotates both vaults when the server %s", ([, drops]) =>
    Effect.gen(function* () {
      const org = yield* setup;
      org.state.dropsRobotWraps = drops;
      const result = yield* runCredentials(org, robotCommand, REVOKE);

      expect(result.exitCode).toBe(0);
      expect(result.envelopes).toMatchObject([
        {
          ok: true,
          data: { revoked: true, vaultRevoked: true, envRevoked: true, rotationPending: false },
        },
      ]);
      const writes = org.state.calls.filter((name) => /revoke|rotate/u.test(name));
      expect(writes).toStrictEqual(["robot.revoke", "vault.rotate", "env.rotate"]);
      for (const vault of ["credentials", "env"] as const) {
        expect(yield* org.opens(vault, org.members.robot.identity)).toBe(false);
        expect(yield* org.opens(vault, org.members.admin.identity)).toBe(true);
        expect(org.state.vaults[vault]).toMatchObject({ version: 2, pending: false });
      }
    }),
  );

  it.effect("revokes a robot in an organization that has no vault", () =>
    Effect.gen(function* () {
      const org = yield* makeOrg;
      const result = yield* runCredentials(org, robotCommand, REVOKE);
      expect(result.exitCode).toBe(0);
      expect(result.envelopes).toMatchObject([
        {
          ok: true,
          data: { revoked: true, vaultRevoked: false, envRevoked: false, rotationPending: false },
        },
      ]);
      expect(org.state.robotRevoked).toBe(true);
    }),
  );

  it.effect.each([
    ["vault.rotate", true, ["access rotate", "env-vault rotate"]],
    ["env.rotate", true, ["env-vault rotate"]],
    // This server would wrap a plain rotation's key to the robot again.
    ["vault.rotate", false, ["access revoke key-robot"]],
    // Unknown whether the key is still in the vault: a plain rotation comes second.
    ["vault.listWraps", true, ["access revoke key-robot", "access rotate", "env-vault rotate"]],
    ["vault.listWraps", false, ["access revoke key-robot", "access rotate", "env-vault rotate"]],
  ] as const)(
    "names what is left when %s fails (server drops wraps: %s)",
    ([failing, drops, commands]) =>
      Effect.gen(function* () {
        const org = yield* setup;
        org.state.dropsRobotWraps = drops;
        org.state.failing.add(failing);
        const result = yield* runCredentials(org, robotCommand, REVOKE);

        expect(result.exitCode).toBe(1);
        expect(org.state.robotRevoked).toBe(true);
        expect(result.envelopes).toMatchObject([
          {
            ok: false,
            data: {
              revoked: true,
              rotationPending: true,
              commands: commands.map((command) => `better-update credentials ${command}`),
            },
          },
        ]);
      }),
  );

  it.effect("kills the bearer even when nobody can confirm the recipients", () =>
    Effect.gen(function* () {
      const org = yield* setup;
      const result = yield* runCredentials(org, robotCommand, ["revoke", "robot-1"], {
        json: false,
      });
      expect(result.exitCode).toBe(2);
      expect(org.state.robotRevoked).toBe(true);
      expect(org.state.vaults.credentials?.version).toBe(1);
      expect(result.stderr.join("\n")).toContain("better-update credentials access rotate");
    }),
  );

  it.effect("ends the vault access of the robot when its advice is followed in order", () =>
    Effect.gen(function* () {
      const org = yield* setup;
      org.state.dropsRobotWraps = false;
      org.state.failing.add("vault.listWraps");
      const result = yield* runCredentials(org, robotCommand, REVOKE);
      expect(result.envelopes[0]?.data.note).toContain("not a current vault recipient");
      org.state.failing.clear();

      const first = String(result.envelopes[0]?.data.commands[0]);
      const args = first.replace("better-update credentials access ", "").split(" ");
      const finished = yield* runCredentials(org, accessCommand, [...args, "--yes"]);
      expect(finished.exitCode).toBe(0);
      for (const vault of ["credentials", "env"] as const) {
        expect(yield* org.opens(vault, org.members.robot.identity)).toBe(false);
      }
    }),
  );

  it.effect.each([
    ["drops", true, ["access rotate", "env-vault rotate"]],
    ["keeps", false, ["access revoke key-robot"]],
  ] as const)(
    "succeeds for a maintainer, who may not rotate, when the server %s the wraps",
    ([, drops, commands]) =>
      Effect.gen(function* () {
        const org = yield* setup;
        Object.assign(org.state, {
          dropsRobotWraps: drops,
          mayRotate: false,
          profileMayRotate: false,
        });
        // No --yes, and a device outside the vault: a confirmation or an unlock would fail.
        const result = yield* runCredentials(org, robotCommand, ["revoke", "robot-1"], {
          as: org.members.orphan.identity,
        });

        expect(result.exitCode).toBe(0);
        expect(result.envelopes).toHaveLength(1);
        expect(result.envelopes[0]).toMatchObject({ ok: true });
        expect(result.envelopes[0]?.data).toStrictEqual({
          revoked: true,
          id: "robot-1",
          vaultRevoked: false,
          envRevoked: false,
          rotationPending: true,
          commands: commands.map((command) => `better-update credentials ${command}`),
        });
        expect(org.state.robotRevoked).toBe(true);
        expect(org.state.calls.filter((name) => name.endsWith("rotate"))).toStrictEqual([]);
      }),
  );

  it.effect("tells a maintainer what an admin must run", () =>
    Effect.gen(function* () {
      const org = yield* setup;
      Object.assign(org.state, { mayRotate: false, profileMayRotate: false });
      const result = yield* runCredentials(org, robotCommand, REVOKE, { json: false });

      expect(result.exitCode).toBe(0);
      const warnings = result.stderr.join("\n");
      expect(warnings).toContain("Only an org admin can rotate a vault.");
      expect(warnings).toContain("better-update credentials access rotate");
      expect(warnings).toContain("better-update credentials env-vault rotate");
    }),
  );

  it.effect("succeeds when only the server knows that the caller may not rotate", () =>
    Effect.gen(function* () {
      const org = yield* setup;
      org.state.mayRotate = false;
      const result = yield* runCredentials(org, robotCommand, REVOKE);

      expect(result.exitCode).toBe(0);
      expect(result.envelopes).toMatchObject([
        { ok: true, data: { revoked: true, vaultRevoked: false, rotationPending: true } },
      ]);
    }),
  );

  describe("with prompts", () => {
    const revoke = (org: Org, args: readonly string[]) =>
      runCredentials(org, robotCommand, args, { json: false, interactive: true });

    it.effect("asks before the revocation and changes nothing on a no", () =>
      Effect.gen(function* () {
        const org = yield* setup;
        mocks.promptConfirm.mockReset().mockReturnValue(false);
        const result = yield* revoke(org, ["revoke", "robot-1"]);

        expect(result.exitCode).toBe(0);
        expect(mocks.promptConfirm.mock.calls).toStrictEqual([
          ["Revoke robot account ci (robot-1) now?"],
        ]);
        expect(result.stdout.join("\n")).toContain("Nothing was revoked");
        expect(org.state.robotRevoked).toBe(false);
        expect(org.state.vaults).toMatchObject({
          credentials: { version: 1, pending: false },
          env: { version: 1, pending: false },
        });
      }),
    );

    it.effect("revokes and rotates on a yes", () =>
      Effect.gen(function* () {
        const org = yield* setup;
        mocks.promptConfirm.mockReset().mockReturnValue(true);
        const result = yield* revoke(org, ["revoke", "robot-1"]);
        expect(result.exitCode).toBe(0);
        expect(org.state.robotRevoked).toBe(true);
        expect(org.state.vaults).toMatchObject({
          credentials: { version: 2 },
          env: { version: 2 },
        });
      }),
    );

    it.effect("asks nothing with --yes", () =>
      Effect.gen(function* () {
        const org = yield* setup;
        mocks.promptConfirm.mockReset();
        yield* revoke(org, REVOKE);
        expect(mocks.promptConfirm).not.toHaveBeenCalled();
        expect(org.state.robotRevoked).toBe(true);
      }),
    );
  });

  describe("the warning about the whole organization", () => {
    const WARNING = "stop for the whole organization until an org admin rotates the vault";

    /** What was already on stderr when the server got the revocation. */
    const warningsBeforeRevoke = (args: readonly string[], prepare: (org: Org) => void) =>
      Effect.gen(function* () {
        const org = yield* setup;
        prepare(org);
        const stderr: string[] = [];
        let before: string | undefined = undefined;
        const { revoke } = org.api["robot-accounts"];
        const api = {
          ...org.api,
          "robot-accounts": {
            ...org.api["robot-accounts"],
            revoke: (request: Parameters<typeof revoke>[0]) => {
              before = stderr.join("\n");
              return revoke(request);
            },
          },
        } as unknown as typeof org.api;
        yield* runCredentials({ ...org, api }, robotCommand, args, { json: false, stderr });
        return before;
      });

    it.effect("comes before the revocation", () =>
      Effect.gen(function* () {
        const before = yield* warningsBeforeRevoke(["revoke", "robot-1"], () => undefined);
        expect(before).toContain(WARNING);
      }),
    );

    it.effect("comes also when the recipients cannot be read", () =>
      Effect.gen(function* () {
        const before = yield* warningsBeforeRevoke(["revoke", "robot-1"], (org) => {
          org.state.failing.add("vault.listWraps");
        });
        expect(before).toContain(WARNING);
      }),
    );

    it.effect("is left out with --yes", () =>
      Effect.gen(function* () {
        expect(yield* warningsBeforeRevoke(REVOKE, () => undefined)).toBe("");
      }),
    );

    it.effect("is left out when the key holds no vault", () =>
      Effect.gen(function* () {
        const before = yield* warningsBeforeRevoke(["revoke", "robot-1"], (org) => {
          org.state.vaults.credentials = undefined;
          org.state.vaults.env = undefined;
        });
        expect(before).toBe("");
      }),
    );
  });
});
