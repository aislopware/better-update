import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";
import AppleUtils from "@expo/apple-utils";
import { Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";

import { APPLE_APP_SPECIFIC_PASSWORD_ENV } from "../../application/submit-ios-altool";
import { makeOutputModeLayer } from "../../lib/output-mode";
import { fakeTools, quietServices, scopedTempDir } from "../../lib/test-fake-tools";
import { makeTestVault } from "../../lib/test-vault";
import { ApiClientService } from "../../services/api-client";
import { AuthStore } from "../../services/auth-store";
import { CliRuntime } from "../../services/cli-runtime";
import { ConfigStore } from "../../services/config-store";
import { resolveArchive, resolveSubmitBundleIdentifier, submitCommand } from "./index";

import type { ApiClient } from "../../services/api-client";

describe(resolveSubmitBundleIdentifier, () => {
  it.effect("prefers the submit profile's bundle id", () =>
    Effect.gen(function* () {
      expect(
        yield* resolveSubmitBundleIdentifier({
          iosProfile: { bundleIdentifier: "com.example.profile" },
          buildBundleId: "com.example.build",
          projectRoot: "/nonexistent",
        }),
      ).toBe("com.example.profile");
    }),
  );

  it.effect("falls back to the bundle id the submitted build recorded", () =>
    Effect.gen(function* () {
      expect(
        yield* resolveSubmitBundleIdentifier({
          iosProfile: {},
          buildBundleId: "com.example.build",
          projectRoot: "/nonexistent",
        }),
      ).toBe("com.example.build");
    }),
  );

  it.live("is undefined when no profile, build or Expo config names one", () =>
    Effect.acquireUseRelease(
      Effect.promise(async () => mkdtemp(path.join(tmpdir(), "submit-bundle-id-"))),
      (projectRoot) =>
        Effect.gen(function* () {
          expect(
            yield* resolveSubmitBundleIdentifier({
              iosProfile: undefined,
              buildBundleId: undefined,
              projectRoot,
            }),
          ).toBeUndefined();
        }),
      (projectRoot) => Effect.promise(async () => rm(projectRoot, { recursive: true })),
    ),
  );
});

const BUILD_IDS = { id: undefined, path: undefined, url: undefined, latest: false };
const LINK = "https://updates.example.com/api/builds/build-1/artifact?token=secret-token";

describe(resolveArchive, () => {
  const AAB = { distribution: "play-store", artifact: { format: "aab" } };

  /** Resolve against a project whose only build (if any) is `build`; what was asked of the API. */
  const resolve = (
    platform: "ios" | "android",
    build: Readonly<Record<string, unknown>> | undefined,
    source: { readonly id: string } | { readonly latest: true },
  ) =>
    Effect.gen(function* () {
      const stored =
        build === undefined
          ? []
          : [{ id: "build-1", projectId: "project-1", platform, bundleId: null, ...build }];
      const queries: unknown[] = [];
      let links = 0;
      const api = {
        builds: {
          get: () => Effect.succeed(stored[0]),
          list: ({ query }: { readonly query: unknown }) => {
            queries.push(query);
            return Effect.succeed({ items: stored });
          },
          getInstallLink: () => {
            links += 1;
            return Effect.succeed({ artifactUrl: LINK });
          },
        },
      } as unknown as ApiClient;
      const result = yield* resolveArchive(api, "project-1", platform, {
        ...BUILD_IDS,
        ...source,
      }).pipe(Effect.catch((error) => Effect.succeed(error.message)));
      return { result, queries, links };
    });

  it.effect("looks for the newest store build with --latest", () =>
    Effect.gen(function* () {
      const { result, queries } = yield* resolve("android", AAB, { latest: true });
      expect(queries).toMatchObject([{ platform: ["android"], audience: "store", limit: 1 }]);
      expect(result).toMatchObject({ archiveSource: "build", buildId: "build-1" });

      const none = yield* resolve("ios", undefined, { latest: true });
      expect(none.result).toContain("No store build found for ios");
    }),
  );

  it.effect.each([
    { platform: "android", distribution: "direct", format: "apk" },
    { platform: "ios", distribution: "ad-hoc", format: "ipa" },
    { platform: "ios", distribution: "simulator", format: "tar.gz" },
  ] as const)("refuses a $distribution build before downloading it", (build) =>
    Effect.gen(function* () {
      const { result, links } = yield* resolve(
        build.platform,
        { distribution: build.distribution, artifact: { format: build.format } },
        { id: "build-1" },
      );
      expect(result).toContain(`is a ${build.distribution} build (.${build.format})`);
      expect(links).toBe(0);
    }),
  );

  it.effect("refuses a build of another platform", () =>
    Effect.gen(function* () {
      const { result } = yield* resolve("ios", { ...AAB, platform: "macos" }, { id: "build-1" });
      expect(result).toContain("is a macos build; this is a ios submission");
    }),
  );

  it.effect("refuses a build of another project before downloading it", () =>
    Effect.gen(function* () {
      const own = yield* resolve("android", AAB, { id: "build-1" });
      expect(own.result).toMatchObject({ archiveSource: "build", buildId: "build-1" });

      const foreign = yield* resolve(
        "android",
        { ...AAB, projectId: "project-2" },
        { id: "build-1" },
      );
      expect(foreign.result).toContain("belongs to another project");
      expect(foreign.links).toBe(0);
    }),
  );
});

describe("submit --json", () => {
  const runSubmit = Command.runWith(submitCommand, { version: "0.0.0" });

  interface Printed {
    readonly documents: readonly unknown[];
    /** What went to stderr; only a run without `--json` writes there. */
    readonly errors: string;
    readonly exitCode: number;
    readonly recorded: readonly unknown[];
  }

  /** Run `submit` in a project with this submit profile, by default with `--path <file>`. */
  const submit = (
    platform: "ios" | "android",
    profile: Readonly<Record<string, unknown>>,
    options: {
      readonly recordError?: Error;
      readonly args?: readonly string[];
      readonly api?: Readonly<Record<string, unknown>>;
      readonly tools?: Readonly<Record<string, string>>;
      /** The private key that unlocks the vault, when a stored credential is used. */
      readonly identity?: string;
      readonly json?: boolean;
    } = {},
  ): Effect.Effect<Printed> =>
    Effect.gen(function* () {
      const projectRoot = yield* scopedTempDir;
      const archive = path.join(projectRoot, platform === "ios" ? "app.ipa" : "app.aab");
      const recorded: unknown[] = [];
      const documents: unknown[] = [];
      const errors: string[] = [];
      const json = options.json ?? true;
      let exitCode = 0;
      yield* fakeTools({ xcrun: "exit 0", ...options.tools });
      yield* Effect.promise(async () => {
        await writeFile(archive, "archive bytes");
        await writeFile(
          path.join(projectRoot, "eas.json"),
          JSON.stringify({ submit: { production: { [platform]: profile } } }),
        );
      });
      const api = {
        ...options.api,
        submissions: {
          create: ({ payload }: { readonly payload: object }) => {
            recorded.push(payload);
            return options.recordError === undefined
              ? Effect.succeed({ id: "submission-1", ...payload })
              : Effect.fail(options.recordError);
          },
        },
      } as unknown as ApiClient;
      const env: Readonly<Record<string, string | undefined>> = {
        BETTER_UPDATE_PROJECT_ID: "project-1",
        BETTER_UPDATE_IDENTITY: options.identity,
      };
      const services = Layer.mergeAll(
        quietServices,
        makeOutputModeLayer(json),
        FetchHttpClient.layer,
        Layer.succeed(CliRuntime, {
          cwd: Effect.succeed(projectRoot),
          getEnv: (name: string) => Effect.succeed(env[name]),
          setExitCode: (code: number) =>
            Effect.sync(() => {
              exitCode = code;
            }),
        } as unknown as typeof CliRuntime.Service),
        Layer.succeed(ApiClientService, {
          get: Effect.succeed(api),
        } as unknown as typeof ApiClientService.Service),
        Layer.succeed(AuthStore, {} as unknown as typeof AuthStore.Service),
        Layer.succeed(ConfigStore, {} as unknown as typeof ConfigStore.Service),
      );
      const log = vi.spyOn(console, "log").mockImplementation((line: string) => {
        if (json) {
          documents.push(JSON.parse(line));
        }
      });
      const errorLog = vi.spyOn(console, "error").mockImplementation((line: string) => {
        errors.push(line);
      });
      yield* (
        runSubmit([
          "--platform",
          platform,
          ...(options.args ?? ["--path", archive]),
        ]) as Effect.Effect<void, never, Layer.Success<typeof services>>
      ).pipe(
        Effect.provide(services),
        Effect.ensuring(
          Effect.sync(() => {
            log.mockRestore();
            errorLog.mockRestore();
          }),
        ),
      );
      return { documents, errors: errors.join("\n"), exitCode, recorded };
    }).pipe(Effect.scoped);

  const IOS_PROFILE = { bundleIdentifier: "com.example.app", appleId: "dev@example.com" };

  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const SERVICE_ACCOUNT = JSON.stringify({
    type: "service_account",
    client_email: "play@example.com",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
    token_uri: "https://oauth.example.com/token",
  });

  beforeEach(() => {
    vi.stubEnv(APPLE_APP_SPECIFIC_PASSWORD_ENV, "abcd-efgh-ijkl-mnop");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.live("prints the submission once the store has the binary", () =>
    Effect.gen(function* () {
      const { documents, exitCode } = yield* submit("ios", IOS_PROFILE);
      expect(documents).toHaveLength(1);
      expect(documents[0]).toMatchObject({
        ok: true,
        data: {
          status: "submitted",
          submission: { id: "submission-1", platform: "ios", archiveSource: "path" },
        },
      });
      expect(exitCode).toBe(0);
    }),
  );

  it.live("fails with exit 5 when nothing could be uploaded", () =>
    Effect.gen(function* () {
      vi.stubEnv(APPLE_APP_SPECIFIC_PASSWORD_ENV, "");
      const { documents, exitCode, recorded } = yield* submit("ios", IOS_PROFILE);
      expect(documents).toHaveLength(1);
      expect(documents[0]).toMatchObject({
        ok: false,
        error: { code: 5, tag: "MissingCredentialsError" },
      });
      const text = JSON.stringify(documents[0]);
      for (const part of ["Nothing was uploaded", "ascApiKeyId", APPLE_APP_SPECIFIC_PASSWORD_ENV]) {
        expect(text).toContain(part);
      }
      expect(exitCode).toBe(5);
      expect(recorded).toStrictEqual([]);
    }),
  );

  /** A submit whose build is on App Store Connect, where processing it failed. */
  const submitUnprocessable = (json: boolean) =>
    Effect.gen(function* () {
      vi.spyOn(AppleUtils.Build, "getAsync").mockResolvedValue([
        { id: "asc-build-1", attributes: { version: "42", processingState: "FAILED" } },
      ] as unknown as AppleUtils.Build[]);
      vi.stubGlobal("fetch", async () => new Response("ipa bytes"));
      const vault = yield* makeTestVault;
      const { id, ...sealed } = yield* vault.seal("asc-api-key", {
        p8Pem: generateKeyPairSync("ec", {
          namedCurve: "P-256",
          publicKeyEncoding: { type: "spki", format: "pem" },
          privateKeyEncoding: { type: "pkcs8", format: "pem" },
        }).privateKey,
      });
      return yield* submit(
        "ios",
        { bundleIdentifier: "com.example.app", ascAppId: "1", ascApiKeyId: "asc-1" },
        {
          identity: vault.privateKey,
          tools: {
            unzip: `
if [ "$1" = "-Z1" ]; then echo Payload/App.app/Info.plist; exit; fi
echo '<plist version="1.0"><dict><key>CFBundleVersion</key><string>42</string></dict></plist>'`,
          },
          api: {
            ...vault.api,
            ascApiKeys: {
              getCredentials: () =>
                Effect.succeed({ ascApiKeyId: id, keyId: "K1", issuerId: "issuer-1", ...sealed }),
            },
            builds: {
              list: () =>
                Effect.succeed({
                  items: [
                    {
                      id: "build-1",
                      platform: "ios",
                      distribution: "app-store",
                      artifact: { format: "ipa" },
                      bundleId: "com.example.app",
                    },
                  ],
                }),
              getInstallLink: () => Effect.succeed({ artifactUrl: LINK }),
            },
          },
          json,
          args: ["--latest", "--what-to-test=Try login"],
        },
      );
    });

  it.live("says the build is on App Store Connect when only TestFlight fails", () =>
    Effect.gen(function* () {
      const { documents, exitCode, recorded } = yield* submitUnprocessable(true);
      expect(recorded).toMatchObject([{ metadataComplete: false, buildVersion: "42" }]);
      expect(documents).toHaveLength(1);
      expect(documents[0]).toMatchObject({
        ok: false,
        error: { tag: "Unknown", code: 1, message: expect.stringContaining("build 42") },
        data: {
          uploaded: true,
          platform: "ios",
          buildId: "build-1",
          buildVersion: "42",
          metadataComplete: false,
          submissionId: "submission-1",
        },
      });
      expect(JSON.stringify(documents[0])).not.toContain("secret-token");
      expect(exitCode).toBe(1);
    }),
  );

  it.live("suggests the submitted build again, not --latest, for the TestFlight step", () =>
    Effect.gen(function* () {
      const { errors, exitCode } = yield* submitUnprocessable(false);
      expect(errors).toContain("Only the TestFlight configuration is missing");
      expect(errors).toContain(
        "better-update submit --platform ios --profile production --id build-1 --what-to-test='Try login'",
      );
      expect(exitCode).toBe(1);
    }),
  );

  /** Google's token endpoint and Play API; the version code it reads is 42. */
  const playFetch = async (url: string) => {
    if (url.startsWith("https://oauth.example.com/")) {
      return Response.json({ access_token: "example" });
    }
    return Response.json(url.includes("/bundles") ? { versionCode: 42 } : { id: "edit-1" });
  };

  const submitToPlay = (android: Readonly<Record<string, unknown>>, recordError?: Error) =>
    Effect.gen(function* () {
      const serviceAccountKeyPath = path.join(yield* scopedTempDir, "service-account.json");
      yield* Effect.promise(async () => writeFile(serviceAccountKeyPath, SERVICE_ACCOUNT));
      const fetchMock = vi.fn<typeof playFetch>(playFetch);
      vi.stubGlobal("fetch", fetchMock);
      const printed = yield* submit(
        "android",
        { applicationId: "com.example.app", serviceAccountKeyPath, ...android },
        recordError === undefined ? {} : { recordError },
      );
      return { ...printed, requests: fetchMock.mock.calls.length };
    }).pipe(Effect.scoped);

  it.live("says the bundle is on Google Play when only the record fails", () =>
    Effect.gen(function* () {
      const { documents, exitCode } = yield* submitToPlay({}, new Error("permission denied"));
      expect(documents).toHaveLength(1);
      expect(documents[0]).toMatchObject({
        ok: false,
        data: { uploaded: true, platform: "android", versionCode: 42 },
      });
      const text = JSON.stringify(documents[0]);
      expect(text).toContain("already on Google Play");
      expect(text).toContain("permission denied");
      expect(exitCode).toBe(1);
    }),
  );

  it.live("sends nothing to Google when releaseStatus is misspelled", () =>
    Effect.gen(function* () {
      const { documents, exitCode, requests } = yield* submitToPlay({ releaseStatus: "Draft" });
      expect(documents).toHaveLength(1);
      expect(documents[0]).toMatchObject({ ok: false, error: { tag: "BuildProfileError" } });
      expect(exitCode).toBe(2);
      expect(requests).toBe(0);
    }),
  );
});
