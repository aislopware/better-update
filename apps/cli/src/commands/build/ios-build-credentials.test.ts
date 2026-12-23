import { it } from "@effect/vitest";
import { Effect, Layer, Ref } from "effect";

import { makeIosSetupSession } from "../../application/credentials-interactive";
import { quietServices } from "../../lib/test-fake-tools";
import { AppleAuth } from "../../services/apple-auth";
import { ensurePerTargetCredentials } from "./ios-build-credentials";

import type { IosSetupSession } from "../../application/credentials-interactive";
import type { ApiClient } from "../../services/api-client";

const APP = "com.example.app";
const WIDGET = "com.example.app.widget";

const target = (bundleId: string) => ({
  targetName: bundleId,
  bundleId,
  productType: "com.apple.product-type.application",
  buildConfigurationUuid: "",
});

/** Ensure the app and its widget headless, with the server failing on the bundles in `failures`. */
const ensure = (
  failures: Readonly<Record<string, "NotFound" | "BadRequest" | "Forbidden">>,
  options: {
    readonly freezeCredentials?: boolean;
    readonly ensured?: string;
    readonly setupSession?: IosSetupSession;
  } = {},
) => {
  const resolved: string[] = [];
  const api = {
    buildCredentials: {
      resolve: ({ payload }: { readonly payload: { readonly bundleIdentifier: string } }) =>
        Effect.suspend((): Effect.Effect<unknown, unknown> => {
          resolved.push(payload.bundleIdentifier);
          const tag = failures[payload.bundleIdentifier];
          return tag === undefined
            ? Effect.succeed({ platform: "ios", profileStale: false, context: {} })
            : Effect.fail({ _tag: tag, message: tag });
        }),
    },
  } as unknown as ApiClient;
  return ensurePerTargetCredentials({
    api,
    projectId: "project-1",
    distribution: "app-store",
    // Out of order, as a project file may list them.
    signedTargets: [target(WIDGET), target(APP)] as unknown as Parameters<
      typeof ensurePerTargetCredentials
    >[0]["signedTargets"],
    mainBundleIdentifier: APP,
    ensuredBundleIdentifier: options.ensured ?? "com.example.other",
    setupSession: options.setupSession,
    freezeCredentials: options.freezeCredentials ?? false,
  }).pipe(
    Effect.as(resolved),
    Effect.provide(
      Layer.mergeAll(
        quietServices,
        Layer.mock(AppleAuth, {
          buildRequestContext: vi.fn<AppleAuth["Service"]["buildRequestContext"]>(),
        }),
      ),
    ),
  );
};

describe(ensurePerTargetCredentials, () => {
  it.effect("leaves an extension the server does not know to the download, after the app", () =>
    Effect.gen(function* () {
      expect(yield* ensure({ [WIDGET]: "NotFound" })).toStrictEqual([APP, WIDGET]);
    }),
  );

  it.effect("skips the bundle the build has already ensured", () =>
    Effect.gen(function* () {
      expect(yield* ensure({}, { ensured: APP })).toStrictEqual([WIDGET]);
    }),
  );

  it.effect.each([
    { ensured: APP, continues: true },
    // Another app's certificate does not sign this build.
    { ensured: "com.example.other", continues: false },
  ])("continues the answers of $ensured: $continues", ({ ensured, continues }) =>
    Effect.gen(function* () {
      const setupSession = yield* makeIosSetupSession;
      // Every bundle that resolves leaves its certificate in the session.
      yield* ensure({}, { ensured, setupSession, freezeCredentials: true });
      expect((yield* Ref.get(setupSession.path)) !== null).toBe(continues);
    }),
  );

  it.effect.each([
    {
      name: "a half-configured extension",
      failures: { [WIDGET]: "BadRequest" as const },
      tag: "MissingCredentialsError",
    },
    {
      name: "a denied extension",
      failures: { [WIDGET]: "Forbidden" as const },
      tag: "Forbidden",
    },
    {
      name: "an unregistered app",
      failures: { [APP]: "NotFound" as const },
      tag: "MissingCredentialsError",
    },
    {
      name: "an unregistered extension with frozen credentials",
      failures: { [WIDGET]: "NotFound" as const },
      options: { freezeCredentials: true },
      tag: "MissingCredentialsError",
    },
  ])("still fails on $name", ({ failures, options, tag }) =>
    Effect.gen(function* () {
      expect(yield* Effect.flip(ensure(failures, options))).toMatchObject({ _tag: tag });
    }),
  );
});
