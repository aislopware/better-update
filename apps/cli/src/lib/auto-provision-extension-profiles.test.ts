import { it } from "@effect/vitest";
import { Effect } from "effect";

import { autoProvisionExtensionProfiles } from "./auto-provision-extension-profiles";
import { AuthRequiredError } from "./exit-codes";
import { quietServices } from "./test-fake-tools";

import type { ApiClient } from "../services/api-client";
// eslint-disable-next-line import-plugin/no-namespace -- a typed vi.mock factory needs the full module namespace type
import type * as GeneratorModule from "./credentials-generator-apple";

const mocks = vi.hoisted(() => ({
  generate: vi.fn<(...args: unknown[]) => Effect.Effect<unknown, unknown>>(),
}));

vi.mock(import("./credentials-generator-apple"), async (importOriginal) => ({
  ...(await importOriginal()),
  ascKeyRequestContext: (() =>
    Effect.succeed({})) as unknown as typeof GeneratorModule.ascKeyRequestContext,
  generateAndUploadProvisioningProfile:
    mocks.generate as unknown as typeof GeneratorModule.generateAndUploadProvisioningProfile,
}));

const api = {
  iosBundleConfigurations: { create: () => Effect.succeed({ id: "binding-1" }) },
} as unknown as ApiClient;

const provision = (
  missing: readonly string[],
  appClips: readonly string[] = [],
  ascApiKeyId: string | null = "asc-key-1",
) =>
  autoProvisionExtensionProfiles(api, {
    mainContext: {
      ascApiKeyId,
      distributionCertificateId: "cert-1",
      appleTeamId: "team-row-1",
    },
    mainBundleIdentifier: "com.example.app",
    missing,
    appClips,
    projectId: "project-1",
    distribution: "app-store",
    distributionType: "APP_STORE",
  });

const generated = {
  id: "profile-1",
  profileBase64: "",
  developerPortalIdentifier: "uuid-1",
  profileName: "Profile",
};

describe(autoProvisionExtensionProfiles, () => {
  it.effect("provisions one bundle at a time, telling App Clips apart", () =>
    Effect.gen(function* () {
      let running = 0;
      let most = 0;
      const inputs: unknown[] = [];
      mocks.generate.mockImplementation((_api, input) =>
        Effect.gen(function* () {
          inputs.push(input);
          running += 1;
          most = Math.max(most, running);
          yield* Effect.yieldNow;
          running -= 1;
          return generated;
        }),
      );
      const profiles = yield* provision(
        ["com.example.app.widget", "com.example.app.Clip"],
        ["com.example.app.Clip"],
      );
      expect(profiles.map((profile) => profile.bundleIdentifier)).toStrictEqual([
        "com.example.app.widget",
        "com.example.app.Clip",
      ]);
      expect(inputs).toMatchObject([
        { bundleIdentifier: "com.example.app.widget", appClip: false },
        { bundleIdentifier: "com.example.app.Clip", appClip: true },
      ]);
      expect(most).toBe(1);
    }).pipe(Effect.provide(quietServices)),
  );

  it.effect("says how to bind an App Store Connect key to the configuration being built", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(provision(["com.example.app.widget"], [], null));
      expect(error).toMatchObject({
        _tag: "MissingCredentialsError",
        hint: expect.stringContaining(
          "credentials configure --platform ios --bundle com.example.app --distribution app-store --bind-asc-key <id>",
        ),
      });
    }).pipe(Effect.provide(quietServices)),
  );

  it.effect("keeps a rejected login apart from a provisioning failure", () =>
    Effect.gen(function* () {
      mocks.generate.mockReturnValue(
        Effect.fail(new AuthRequiredError({ message: "Not logged in" })),
      );
      expect(yield* Effect.flip(provision(["com.example.app.widget"]))).toBeInstanceOf(
        AuthRequiredError,
      );
      mocks.generate.mockReturnValue(Effect.fail(new Error("Apple said no")));
      expect(yield* Effect.flip(provision(["com.example.app.widget"]))).toMatchObject({
        _tag: "MissingCredentialsError",
        message: expect.stringContaining("Apple said no"),
      });
    }).pipe(Effect.provide(quietServices)),
  );
});
