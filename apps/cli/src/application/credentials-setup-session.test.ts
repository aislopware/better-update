import { it } from "@effect/vitest";
import AppleUtils from "@expo/apple-utils";
import { Effect, Layer } from "effect";

import type { Context } from "effect";

import { makeInteractiveModeLayer } from "../lib/interactive-mode";
import { quietServices } from "../lib/test-fake-tools";
import { AppleAuth } from "../services/apple-auth";
import { ensureIosCredentials, makeIosSetupSession } from "./credentials-interactive";

// eslint-disable-next-line import-plugin/no-namespace -- vi.mock factory return must satisfy the full module namespace type
import type * as GeneratorModule from "../lib/credentials-generator-apple";
// eslint-disable-next-line import-plugin/no-namespace -- same reason
import type * as PromptsModule from "../lib/prompts";
import type { ApiClient } from "../services/api-client";

const mocks = vi.hoisted(() => ({
  /** Every question asked, by its text. */
  asked: [] as string[],
  /** The certificate each profile was made for. */
  profiles: [] as { bundleIdentifier: string; distributionCertificateId: string }[],
  /** Bundles whose profile Apple refuses. */
  refused: new Set<string>(),
}));

vi.mock(import("../lib/prompts"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    promptSelect: (message: string) =>
      Effect.sync(() => {
        mocks.asked.push(message);
        return "__apple-id__";
      }),
    promptConfirm: (message: string) =>
      Effect.sync(() => {
        mocks.asked.push(message);
        return false;
      }),
  } as unknown as typeof PromptsModule;
});

vi.mock(import("../lib/credentials-generator-apple"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    ascKeyRequestContext: () => Effect.succeed({ teamId: "AAAAAAAAAA" }),
    generateAndUploadProvisioningProfile: (
      _api: unknown,
      input: { bundleIdentifier: string; distributionCertificateId: string },
    ) =>
      Effect.suspend(() => {
        if (mocks.refused.has(input.bundleIdentifier)) {
          return Effect.fail({ _tag: "AppleIdGenerateFailedError", message: "wrong team" });
        }
        mocks.profiles.push({
          bundleIdentifier: input.bundleIdentifier,
          distributionCertificateId: input.distributionCertificateId,
        });
        return Effect.succeed({ id: `profile-${input.bundleIdentifier}` });
      }),
  } as unknown as typeof GeneratorModule;
});

const APP = "com.example.app";
const WIDGET = "com.example.app.widget";
const SHARE = "com.example.app.share";

interface Bundle {
  readonly appleTeamId: string;
  readonly stale?: boolean;
}

/** An organization with certificates of its own, where `configured` bundles resolve. */
const makeApi = (
  configured: Readonly<Record<string, Bundle>>,
  ascApiKeyId: string | null,
): { api: ApiClient; created: Record<string, unknown>[] } => {
  const bundles = new Map(Object.entries(configured));
  const created: Record<string, unknown>[] = [];
  const api = {
    buildCredentials: {
      resolve: ({ payload }: { payload: { bundleIdentifier: string } }) => {
        const bundle = bundles.get(payload.bundleIdentifier);
        return bundle === undefined
          ? Effect.fail({ _tag: "NotFound", message: "No iOS bundle configuration" })
          : Effect.succeed({
              platform: "ios",
              profileStale: bundle.stale === true,
              context: {
                ascApiKeyId,
                distributionCertificateId: "cert-app",
                appleTeamId: bundle.appleTeamId,
                appleTeamIdentifier: "AAAAAAAAAA",
              },
            });
      },
    },
    ascApiKeys: {
      list: () =>
        Effect.succeed({
          items: ascApiKeyId === null ? [] : [{ id: ascApiKeyId, appleTeamId: "team-1" }],
        }),
    },
    appleProvisioningProfiles: { list: () => Effect.succeed({ items: [] }) },
    iosBundleConfigurations: {
      list: () =>
        Effect.succeed({
          items: [...bundles].map(([bundleIdentifier, { appleTeamId }]) => ({
            id: `config-${bundleIdentifier}`,
            bundleIdentifier,
            distributionType: "APP_STORE",
            appleTeamId,
            appleDistributionCertificateId: "cert-app",
            ascApiKeyId: null,
          })),
        }),
      create: ({ payload }: { payload: Record<string, unknown> }) =>
        Effect.sync(() => {
          created.push(payload);
          bundles.set(String(payload["bundleIdentifier"]), { appleTeamId: "team-1" });
          return {};
        }),
      update: () => Effect.succeed({}),
    },
  } as unknown as ApiClient;
  return { api, created };
};

/** Ensure `targets` one after the other in one run, and count the Apple ID logins. */
const ensureAll = (api: ApiClient, targets: readonly string[]) =>
  Effect.gen(function* () {
    const setupSession = yield* makeIosSetupSession;
    let logins = 0;
    const appleAuth = Layer.succeed(AppleAuth, {
      ensureLoggedIn: () =>
        Effect.sync(() => {
          logins += 1;
          return { username: "dev@example.com", teamId: "AAAAAAAAAA", teamName: "Example" };
        }),
      buildRequestContext: () => ({}),
    } as unknown as Context.Service.Shape<typeof AppleAuth>);
    const outcomes: string[] = [];
    for (const bundleIdentifier of targets) {
      const outcome = yield* ensureIosCredentials(
        api,
        { projectId: "project-1", bundleIdentifier, distribution: "app-store" },
        { freezeCredentials: false, setupSession },
      ).pipe(
        Effect.match({ onSuccess: () => "ok", onFailure: (error) => error._tag }),
        Effect.provide(
          Layer.merge(Layer.merge(quietServices, appleAuth), makeInteractiveModeLayer(true)),
        ),
      );
      outcomes.push(outcome);
    }
    return { logins, outcomes };
  });

describe("credentials of several targets in one run", () => {
  beforeEach(() => {
    mocks.asked.length = 0;
    mocks.profiles.length = 0;
    mocks.refused.clear();
    vi.spyOn(AppleUtils.ApiKey, "getAsync").mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.effect("sets up an extension with the certificate and key of the configured app", () =>
    Effect.gen(function* () {
      const { api, created } = makeApi({ [APP]: { appleTeamId: "team-1" } }, "asc-key-1");
      const { logins } = yield* ensureAll(api, [APP, WIDGET]);

      expect(mocks.asked).toStrictEqual([]);
      expect(logins).toBe(0);
      expect(created).toMatchObject([
        {
          bundleIdentifier: WIDGET,
          appleTeamId: "team-1",
          appleDistributionCertificateId: "cert-app",
          ascApiKeyId: "asc-key-1",
        },
      ]);
    }),
  );

  it.effect("logs in once, and offers a key once, when the app's team has no key", () =>
    Effect.gen(function* () {
      const { api, created } = makeApi({ [APP]: { appleTeamId: "team-1" } }, null);
      const { logins } = yield* ensureAll(api, [APP, WIDGET, SHARE]);

      expect(logins).toBe(1);
      expect(mocks.asked).toHaveLength(1);
      expect(mocks.asked[0]).toContain("Create an App Store Connect API key");
      expect(created.map((entry) => entry["appleDistributionCertificateId"])).toStrictEqual([
        "cert-app",
        "cert-app",
      ]);
    }),
  );

  it.effect("reuses the login for stale profiles of the same Apple team only", () =>
    Effect.gen(function* () {
      const stale = (appleTeamId: string) => ({ appleTeamId, stale: true });
      const { api } = makeApi(
        { [APP]: stale("team-1"), [WIDGET]: stale("team-1"), [SHARE]: stale("team-2") },
        null,
      );
      const { logins, outcomes } = yield* ensureAll(api, [APP, WIDGET, SHARE]);
      expect(outcomes).toStrictEqual(["ok", "ok", "ok"]);
      expect(logins).toBe(2);
    }),
  );

  it.effect("logs in again after a login that did not work for the team", () =>
    Effect.gen(function* () {
      mocks.refused.add(APP);
      const { api } = makeApi(
        {
          [APP]: { appleTeamId: "team-1", stale: true },
          [WIDGET]: { appleTeamId: "team-1", stale: true },
        },
        null,
      );
      const { logins, outcomes } = yield* ensureAll(api, [APP, WIDGET]);
      expect(outcomes).toStrictEqual(["AppleIdGenerateFailedError", "ok"]);
      expect(logins).toBe(2);
    }),
  );
});
