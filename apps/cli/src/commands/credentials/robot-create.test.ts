import { it } from "@effect/vitest";
import { Effect } from "effect";

import { makeOrg, runCredentials } from "../../../tests/helpers/vault-org";
import { accessCommand } from "./access";
import { robotCommand } from "./robot";

const CREATE = ["create", "--name", "ci", "--project", "project-1", "--no-grant"];

/** An organization with a vault that the new robot's key is not in yet. */
const setup = Effect.gen(function* () {
  const org = yield* makeOrg;
  yield* org.setVault("credentials", [org.members.admin, org.members.recovery]);
  Object.assign(org.api["robot-accounts"], {
    create: () =>
      Effect.succeed({
        id: "robot-1",
        name: "ci",
        projectId: "project-1",
        role: "developer",
        userEncryptionKeyId: org.members.robot.id,
        bearerSecret: "bu_robot_example",
      }),
  });
  return org;
});

describe("robot create --no-grant", () => {
  it.effect("prints an `access grant` command that works", () =>
    Effect.gen(function* () {
      const org = yield* setup;
      const { stdout } = yield* runCredentials(org, robotCommand, CREATE, { json: false });
      const keyId = /credentials access grant (?<id>\S+)/u.exec(stdout.join("\n"))?.groups?.["id"];

      const granted = yield* runCredentials(org, accessCommand, ["grant", keyId ?? "", "--yes"]);
      expect(granted.exitCode).toBe(0);
      expect(yield* org.opens("credentials", org.members.robot.identity)).toBe(true);
    }),
  );

  it.effect("returns the id of the vault key with --json", () =>
    Effect.gen(function* () {
      const org = yield* setup;
      const { envelopes } = yield* runCredentials(org, robotCommand, CREATE);
      expect(envelopes).toMatchObject([
        { ok: true, data: { id: "robot-1", userEncryptionKeyId: "key-robot", granted: false } },
      ]);
    }),
  );
});
