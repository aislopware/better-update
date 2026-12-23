import { it } from "@effect/vitest";
import { Effect } from "effect";

import { makeOrg, runCredentials } from "../../tests/helpers/vault-org";
import { projectsCommand } from "./projects";

import type { ApiClient } from "../services/api-client";

const ROTATE_CREDENTIALS = "better-update credentials access rotate";
const ROTATE_ENV = "better-update credentials env-vault rotate";
const DELETE = ["delete", "proj-1", "--yes"];

/** An org whose only project owns the robot, as the server deletes the two together. */
const setup = (robotHolds: boolean) =>
  Effect.gen(function* () {
    const org = yield* makeOrg;
    const { admin, robot, recovery } = org.members;
    const holders = robotHolds ? [admin, robot, recovery] : [admin, recovery];
    yield* org.setVault("credentials", holders);
    yield* org.setVault("env", holders);
    const api = {
      ...org.api,
      projects: {
        delete: () => org.api["robot-accounts"].revoke({ params: { id: "robot-1" } }),
      },
    } as unknown as ApiClient;
    return { ...org, api };
  });

describe("projects delete", () => {
  it.effect("warns before it deletes a project whose robot can open a vault", () =>
    Effect.gen(function* () {
      const org = yield* setup(true);
      // Prompts are off here, so the refused prompt shows what it would have asked.
      const result = yield* runCredentials(org, projectsCommand, ["delete", "proj-1"]);

      expect(result.exitCode).not.toBe(0);
      expect(org.state.robotRevoked).toBe(false);
      expect(result.envelopes[0]?.error?.message).toContain(
        "credential downloads stop for the whole organization until an admin rotates it",
      );
    }),
  );

  it.effect("names the rotations that the server waits for", () =>
    Effect.gen(function* () {
      const org = yield* setup(true);
      const result = yield* runCredentials(org, projectsCommand, DELETE);

      expect(result.exitCode).toBe(0);
      expect(result.envelopes).toMatchObject([
        {
          ok: true,
          data: {
            id: "proj-1",
            deleted: true,
            rotationPending: true,
            commands: [ROTATE_CREDENTIALS, ROTATE_ENV],
          },
        },
      ]);
    }),
  );

  it.effect("prints those commands for a person", () =>
    Effect.gen(function* () {
      const org = yield* setup(true);
      const result = yield* runCredentials(org, projectsCommand, DELETE, { json: false });

      expect(result.exitCode).toBe(0);
      const output = [...result.stdout, ...result.stderr].join("\n");
      expect(output).toContain(ROTATE_CREDENTIALS);
      expect(output).toContain(ROTATE_ENV);
    }),
  );

  it.effect("says nothing about vaults when the robot has no access", () =>
    Effect.gen(function* () {
      const org = yield* setup(false);
      const asked = yield* runCredentials(org, projectsCommand, ["delete", "proj-1"]);
      expect(asked.envelopes[0]?.error?.message).not.toContain("vault");

      const result = yield* runCredentials(org, projectsCommand, DELETE);
      expect(result.envelopes[0]?.data).toStrictEqual({ id: "proj-1", deleted: true });
    }),
  );

  it.effect("warns and still deletes when the recipients cannot be read", () =>
    Effect.gen(function* () {
      const org = yield* setup(true);
      org.state.failing.add("vault.listWraps");
      const asked = yield* runCredentials(org, projectsCommand, ["delete", "proj-1"]);
      expect(asked.envelopes[0]?.error?.message).toContain("If a CI robot of the project");

      const result = yield* runCredentials(org, projectsCommand, DELETE);
      expect(result.exitCode).toBe(0);
      expect(result.envelopes[0]?.data).toMatchObject({
        deleted: true,
        rotationPending: true,
        commands: [ROTATE_CREDENTIALS, ROTATE_ENV],
      });
    }),
  );
});
