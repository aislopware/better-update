import { writeFile } from "node:fs/promises";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { runCommandForTest } from "../../../tests/helpers/run-command";
import { AppleAuthError, AuthRequiredError, MissingCredentialsError } from "../../lib/exit-codes";
import { scopedTempDir } from "../../lib/test-fake-tools";
import { AppleAuth } from "../../services/apple-auth";
import { regenerateProfileCommand } from "./regenerate-profile";

import type { regenerateProvisioningProfile } from "../../application/credentials-interactive-profile";
import type { ApiClient } from "../../services/api-client";

const state = vi.hoisted(() => ({
  attempted: [] as string[],
  failures: {} as Record<string, unknown>,
}));

vi.mock(import("../../application/credentials-interactive-profile"), async (importOriginal) => ({
  ...(await importOriginal()),
  regenerateProvisioningProfile: ((_api: unknown, input: { bundleIdentifier: string }) =>
    Effect.suspend(() => {
      state.attempted.push(input.bundleIdentifier);
      const failure = state.failures[input.bundleIdentifier];
      return failure === undefined
        ? Effect.succeed({ id: `profile-${input.bundleIdentifier}` })
        : Effect.fail(failure);
    })) as unknown as typeof regenerateProvisioningProfile,
}));

const BUNDLES = ["com.example.a", "com.example.b", "com.example.c"] as const;
const [FIRST, SECOND, THIRD] = BUNDLES;

const regenerateAll = (failures: Readonly<Record<string, unknown>>, json = true) =>
  Effect.gen(function* () {
    state.attempted = [];
    state.failures = failures;
    const cwd = yield* scopedTempDir;
    yield* Effect.promise(async () =>
      writeFile(path.join(cwd, "eas.json"), JSON.stringify({ projectId: "project-1" })),
    );
    return yield* runCommandForTest(regenerateProfileCommand, ["--all"], {
      cwd,
      json,
      api: Effect.succeed({
        iosBundleConfigurations: {
          list: () =>
            Effect.succeed({
              items: BUNDLES.map((bundleIdentifier) => ({
                bundleIdentifier,
                distributionType: "AD_HOC",
              })),
            }),
        },
      } as unknown as ApiClient),
      layer: Layer.mock(AppleAuth, {
        buildRequestContext: vi.fn<AppleAuth["Service"]["buildRequestContext"]>(),
      }),
    });
  });

const noCertificate = new MissingCredentialsError({ message: "no certificate", hint: "rebind" });

describe("credentials regenerate-profile --all", () => {
  it.effect("goes on after a bundle that cannot be regenerated and reports both lists", () =>
    Effect.gen(function* () {
      const result = yield* regenerateAll({ [FIRST]: noCertificate });
      expect(state.attempted).toStrictEqual([...BUNDLES]);
      expect(result.exitCode).toBe(5);
      expect(result.envelopes).toMatchObject([
        {
          ok: false,
          error: { tag: "MissingCredentialsError", message: "no certificate" },
          data: {
            regenerated: [{ bundleIdentifier: SECOND }, { bundleIdentifier: THIRD }],
            failed: [{ bundleIdentifier: FIRST, distribution: "ad-hoc" }],
          },
        },
      ]);

      const human = yield* regenerateAll({ [FIRST]: noCertificate }, false);
      expect(human.stderr.join("\n")).toContain(
        "Regenerated 2 of 3 provisioning profile(s). Failed: com.example.a (ad-hoc).",
      );
    }),
  );

  it.effect("stops at a refused Apple login, which every bundle needs", () =>
    Effect.gen(function* () {
      const refused = new AppleAuthError({ message: "wrong password" });
      const result = yield* regenerateAll({ [FIRST]: noCertificate, [SECOND]: refused });
      expect(state.attempted).toStrictEqual([FIRST, SECOND]);
      expect(result.exitCode).toBe(4);
      expect(result.envelopes[0]?.data.failed).toHaveLength(2);
    }),
  );

  it.effect("leaves a missing login to the login retry while nothing has changed", () =>
    Effect.gen(function* () {
      const result = yield* regenerateAll({
        [FIRST]: new AuthRequiredError({ message: "log in" }),
      });
      expect(state.attempted).toStrictEqual([FIRST]);
      expect(result.exitCode).toBe(3);
      expect(result.envelopes[0]).not.toHaveProperty("data");
    }),
  );

  it.effect("returns the regenerated profiles when all succeed", () =>
    Effect.gen(function* () {
      const result = yield* regenerateAll({});
      expect(result.exitCode).toBe(0);
      expect(result.envelopes[0]?.data.regenerated).toHaveLength(3);
    }),
  );
});
