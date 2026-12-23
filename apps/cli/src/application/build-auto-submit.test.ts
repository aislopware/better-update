import { generateKeyPairSync } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { it } from "@effect/vitest";
import AppleUtils from "@expo/apple-utils";
import { Effect } from "effect";

import { AuthRequiredError, PartialCompletionError } from "../lib/exit-codes";
import { fakeTools, quietServices, scopedTempDir } from "../lib/test-fake-tools";
import { makeTestVault, testCommandServices } from "../lib/test-vault";
import { checkAutoSubmit, finishStoredBuild, runAutoSubmit } from "./build-auto-submit";
import { APPLE_APP_SPECIFIC_PASSWORD_ENV } from "./submit-ios-altool";

import type { BuildProfile } from "../lib/build-profile";
import type { ApiClient } from "../services/api-client";

const INSTALL_LINK = "https://updates.example.com/api/builds/build-1/artifact?token=secret-token";
const IOS_SUBMIT = {
  production: { ios: { bundleIdentifier: "com.example.app", appleId: "dev@example.com" } },
};

interface SubmissionRequest {
  readonly payload: { readonly archiveUrl?: string };
}

/** The two calls an auto-submit makes; `refuse` stands in for a failing record. */
const stubApi = (requests: SubmissionRequest[], refuse?: AuthRequiredError) =>
  ({
    builds: { getInstallLink: () => Effect.succeed({ artifactUrl: INSTALL_LINK }) },
    submissions: {
      create: (request: SubmissionRequest) => {
        requests.push(request);
        return refuse === undefined
          ? Effect.succeed({ id: "submission-1", ...request.payload })
          : Effect.fail(refuse);
      },
    },
  }) as unknown as ApiClient;

/** A project with a built IPA, this `submit` section, and an altool that records its arguments. */
const project = (submit: Readonly<Record<string, unknown>>) =>
  Effect.gen(function* () {
    const projectRoot = yield* scopedTempDir;
    writeFileSync(path.join(projectRoot, "eas.json"), JSON.stringify({ submit }));
    const artifactPath = path.join(projectRoot, "app.ipa");
    writeFileSync(artifactPath, "ipa bytes");
    const tools = yield* fakeTools({ xcrun: 'echo "$*" > "$TOOL_DIR/altool"' });
    const altoolLog = path.join(tools, "altool");
    return {
      input: {
        projectRoot,
        projectId: "project-1",
        platform: "ios" as const,
        profileName: "production",
        buildId: "build-1",
        artifactPath,
      },
      altoolArgs: () => (existsSync(altoolLog) ? readFileSync(altoolLog, "utf8") : undefined),
    };
  });

const buildSummary = { "Build ID": "build-1" };

beforeEach(() => {
  vi.stubEnv(APPLE_APP_SPECIFIC_PASSWORD_ENV, "abcd-efgh-ijkl-mnop");
  // Nothing here may touch the network: the artifact is on disk.
  vi.stubGlobal("fetch", async () => {
    throw new Error("unexpected request");
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe(runAutoSubmit, () => {
  it.live("uploads the local artifact and records the stored build", () =>
    Effect.gen(function* () {
      const { input, altoolArgs } = yield* project(IOS_SUBMIT);
      const requests: SubmissionRequest[] = [];
      const result = yield* runAutoSubmit({ ...input, api: stubApi(requests), buildSummary });

      expect(altoolArgs()).toContain(`--file ${input.artifactPath}`);
      expect(requests).toMatchObject([
        {
          payload: { archiveSource: "build", buildId: "build-1", archiveUrl: INSTALL_LINK },
        },
      ]);
      expect(result).toMatchObject({ status: "submitted", submission: { id: "submission-1" } });
      expect(JSON.stringify(result)).not.toContain("secret-token");
    }).pipe(Effect.scoped, Effect.provide(quietServices)),
  );

  it.live("says why it skipped the upload", () =>
    Effect.gen(function* () {
      vi.stubEnv(APPLE_APP_SPECIFIC_PASSWORD_ENV, "");
      const { input, altoolArgs } = yield* project(IOS_SUBMIT);
      const requests: SubmissionRequest[] = [];
      const result = yield* runAutoSubmit({ ...input, api: stubApi(requests), buildSummary });

      expect(result).toStrictEqual({
        status: "skipped",
        reason: expect.stringContaining("ascApiKeyId") as unknown,
      });
      expect(requests).toStrictEqual([]);
      expect(altoolArgs()).toBeUndefined();
    }).pipe(Effect.scoped, Effect.provide(quietServices)),
  );

  it.live("reports the upload and the build when only the record fails", () =>
    Effect.gen(function* () {
      const { input } = yield* project(IOS_SUBMIT);
      const api = stubApi([], new AuthRequiredError({ message: "session expired" }));
      const error = yield* Effect.flip(runAutoSubmit({ ...input, api, buildSummary }));

      expect(error).toBeInstanceOf(PartialCompletionError);
      expect(error.message).toContain("already on App Store Connect");
      expect(error.message).toContain("session expired");
      expect(error.data).toMatchObject({
        "Build ID": "build-1",
        autoSubmit: { status: "failed", uploaded: true, platform: "ios", buildId: "build-1" },
      });
      // Repeating `build --auto-submit` would make a new build.
      expect(error.detail).toContain(
        "better-update submit --platform ios --profile production --id build-1",
      );
    }).pipe(Effect.scoped, Effect.provide(quietServices)),
  );

  it.live("keeps the notes in the submit it suggests when the upload fails", () =>
    Effect.gen(function* () {
      const { input } = yield* project(IOS_SUBMIT);
      yield* fakeTools({ xcrun: "exit 1" });
      const error = yield* Effect.flip(
        runAutoSubmit({
          ...input,
          api: stubApi([]),
          buildSummary,
          whatToTest: "- Try the app's login",
        }),
      );

      expect(error.data).toStrictEqual({ ...buildSummary, autoSubmit: { status: "failed" } });
      expect(error.detail).toBe(
        String.raw`Build build-1 is stored. Submit it with: better-update submit --platform ios --profile production --id build-1 --what-to-test='- Try the app'\''s login'`,
      );
    }).pipe(Effect.scoped, Effect.provide(quietServices)),
  );

  it.live("says the build is on App Store Connect when only TestFlight fails", () =>
    Effect.gen(function* () {
      const { input } = yield* project({
        production: {
          ios: { bundleIdentifier: "com.example.app", ascAppId: "1", ascApiKeyId: "asc-1" },
        },
      });
      yield* fakeTools({
        unzip: `
if [ "$1" = "-Z1" ]; then echo Payload/App.app/Info.plist; exit; fi
echo '<plist version="1.0"><dict><key>CFBundleVersion</key><string>42</string></dict></plist>'`,
      });
      vi.spyOn(AppleUtils.Build, "getAsync").mockResolvedValue([
        { id: "asc-build-1", attributes: { version: "42", processingState: "FAILED" } },
      ] as unknown as AppleUtils.Build[]);
      const vault = yield* makeTestVault;
      const { privateKey } = generateKeyPairSync("ec", {
        namedCurve: "P-256",
        publicKeyEncoding: { type: "spki", format: "pem" },
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
      });
      const { id, ...sealed } = yield* vault.seal("asc-api-key", { p8Pem: privateKey });
      const requests: SubmissionRequest[] = [];
      const api = {
        ...stubApi(requests),
        ...vault.api,
        ascApiKeys: {
          getCredentials: () =>
            Effect.succeed({ ascApiKeyId: id, keyId: "K1", issuerId: "issuer-1", ...sealed }),
        },
      } as unknown as ApiClient;

      const error = yield* Effect.flip(
        runAutoSubmit({ ...input, api, buildSummary, whatToTest: "Try login" }),
      ).pipe(
        Effect.provide(
          testCommandServices({
            projectRoot: input.projectRoot,
            api,
            privateKey: vault.privateKey,
          }),
        ),
      );

      expect(requests).toMatchObject([
        { payload: { metadataComplete: false, buildVersion: "42" } },
      ]);
      expect(error.failure).toMatchObject({
        _tag: "CliSubmitError",
        code: "TESTFLIGHT_BUILD_PROCESSING_FAILED",
      });
      expect(error.data).toStrictEqual({
        ...buildSummary,
        autoSubmit: {
          status: "failed",
          uploaded: true,
          platform: "ios",
          buildId: "build-1",
          buildVersion: "42",
          metadataComplete: false,
          submissionId: "submission-1",
        },
      });
      expect(error.detail).toContain("Only the TestFlight configuration is missing");
      expect(error.detail).toContain("--id build-1 --what-to-test='Try login'");
    }).pipe(Effect.scoped, Effect.provide(quietServices)),
  );
});

describe(finishStoredBuild, () => {
  /** What `--json` prints for a stored build. */
  const printed = (autoSubmit: boolean) =>
    Effect.gen(function* () {
      const { input } = yield* project(IOS_SUBMIT);
      const lines: string[] = [];
      const log = vi.spyOn(console, "log").mockImplementation((line: string) => {
        lines.push(line);
      });
      yield* finishStoredBuild({
        ...input,
        api: stubApi([]),
        autoSubmit,
        summary: [["Build ID", "build-1"]],
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            log.mockRestore();
          }),
        ),
      );
      return lines.map((line): unknown => JSON.parse(line));
    }).pipe(Effect.scoped, Effect.provide(quietServices));

  it.live("prints one document for the build and its submit", () =>
    Effect.gen(function* () {
      expect(yield* printed(true)).toMatchObject([
        { ok: true, data: { "Build ID": "build-1", autoSubmit: { status: "submitted" } } },
      ]);
      expect(yield* printed(false)).toMatchObject([{ ok: true, data: { "Build ID": "build-1" } }]);
    }),
  );
});

describe(checkAutoSubmit, () => {
  const check = (submit: Readonly<Record<string, unknown>>, format: "apk" | "aab") =>
    Effect.gen(function* () {
      const { input } = yield* project(submit);
      const buildProfile = {
        name: "preview",
        environment: "preview",
        android: { format, distribution: format === "aab" ? "play-store" : "direct" },
      } satisfies BuildProfile;
      return yield* checkAutoSubmit({
        requested: true,
        projectRoot: input.projectRoot,
        platform: "android",
        buildProfile,
        submitProfileName: "production",
      }).pipe(
        Effect.as("ok"),
        Effect.catch((error) => Effect.succeed(error.message)),
      );
    }).pipe(Effect.scoped, Effect.provide(quietServices));

  it.live("stops before the build when Google Play could not take its result", () =>
    Effect.gen(function* () {
      const android = { applicationId: "com.example.app" };
      expect(yield* check({ production: { android } }, "aab")).toBe("ok");
      expect(yield* check({ production: { android } }, "apk")).toContain("only an .aab");
      expect(
        yield* check({ production: { android: { ...android, releaseStatus: "Draft" } } }, "aab"),
      ).toContain("releaseStatus");
      expect(
        yield* check(
          { production: { android: { ...android, releaseStatus: "inProgress" } } },
          "aab",
        ),
      ).toContain("rollout is required");
      expect(
        yield* check({ production: { android: { ...android, rollout: 0.1 } } }, "aab"),
      ).toContain("rollout is only allowed");
      expect(
        yield* check(
          { production: { android: { ...android, releaseStatus: "inProgress", rollout: 0.1 } } },
          "aab",
        ),
      ).toBe("ok");
      expect(yield* check({}, "aab")).toContain("submit profile");
    }),
  );

  const checkIos = (
    ios: NonNullable<BuildProfile["ios"]>,
    options: {
      readonly submit?: Readonly<Record<string, unknown>>;
      readonly whatToTest?: string;
    } = {},
  ) =>
    Effect.gen(function* () {
      const { input } = yield* project(options.submit ?? IOS_SUBMIT);
      return yield* checkAutoSubmit({
        requested: true,
        projectRoot: input.projectRoot,
        platform: "ios",
        buildProfile: { name: "preview", environment: "preview", ios },
        submitProfileName: "production",
        whatToTest: options.whatToTest,
      }).pipe(
        Effect.as("ok"),
        Effect.catch((error) => Effect.succeed(`${error._tag}: ${error.message}`)),
      );
    }).pipe(Effect.scoped, Effect.provide(quietServices));

  it.live("stops before the build when App Store Connect could not take its result", () =>
    Effect.gen(function* () {
      expect(yield* checkIos({ distribution: "app-store" }, { whatToTest: "Try login" })).toBe(
        "ok",
      );
      for (const distribution of ["ad-hoc", "development", "enterprise"] as const) {
        const refused = yield* checkIos({ distribution });
        expect(refused).toContain("InvalidArgumentError");
        expect(refused).toContain(`"preview" makes an iOS ${distribution} build`);
      }
      expect(yield* checkIos({ distribution: "app-store", simulator: true })).toContain(
        "makes an iOS simulator build",
      );
      expect(yield* checkIos({ distribution: "app-store" }, { whatToTest: " " })).toContain(
        "must not be empty",
      );
      expect(
        yield* checkIos({ distribution: "app-store" }, { whatToTest: "x".repeat(4001) }),
      ).toContain("4001 bytes");
    }),
  );

  it.live("lets an iOS build pass when its submit would only be skipped", () =>
    Effect.gen(function* () {
      const options = { submit: { production: { ios: {} } }, whatToTest: "" };
      expect(yield* checkIos({ distribution: "ad-hoc" }, options)).toBe("ok");

      vi.stubEnv(APPLE_APP_SPECIFIC_PASSWORD_ENV, "");
      expect(yield* checkIos({ distribution: "ad-hoc" })).toBe("ok");
    }),
  );
});
