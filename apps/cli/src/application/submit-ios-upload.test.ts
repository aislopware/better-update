import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

import { it } from "@effect/vitest";
import { Clock, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { APP_NOT_READY_CODE } from "../lib/asc-app-not-ready";
import { AscBuildUploadUnavailableError } from "../lib/asc-build-upload";
import { makeOutputModeLayer } from "../lib/output-mode";
import { fakeTools, quietServices, scopedTempDir } from "../lib/test-fake-tools";
import { CliSubmitError } from "./submit-flow";
import { APPLE_APP_SPECIFIC_PASSWORD_ENV } from "./submit-ios-altool";
import {
  fallbackPasswordAuth,
  pickIosUploader,
  resolveIosUploadAuth,
  runIosSubmit,
  uploadWithAltoolFallback,
} from "./submit-ios-upload";

import type { ArchiveRef } from "./submit-flow";

describe(resolveIosUploadAuth, () => {
  it("prefers the ASC API key even when an app-specific password is configured", () => {
    expect(
      resolveIosUploadAuth({
        appleId: "dev@example.com",
        ascApiKeyId: "key-123",
        hasAppSpecificPassword: true,
      }),
    ).toStrictEqual({ kind: "asc-api-key", ascApiKeyId: "key-123" });
  });

  it("falls back to the app-specific password when no ASC key is configured", () => {
    expect(
      resolveIosUploadAuth({
        appleId: "dev@example.com",
        ascApiKeyId: undefined,
        hasAppSpecificPassword: true,
      }),
    ).toStrictEqual({ kind: "app-specific-password", appleId: "dev@example.com" });
  });

  it("ignores the password when it lacks an appleId", () => {
    expect(
      resolveIosUploadAuth({
        appleId: undefined,
        ascApiKeyId: "key-123",
        hasAppSpecificPassword: true,
      }),
    ).toStrictEqual({ kind: "asc-api-key", ascApiKeyId: "key-123" });
  });

  it("treats a blank ascApiKeyId as absent so the password path can win", () => {
    expect(
      resolveIosUploadAuth({
        appleId: "dev@example.com",
        ascApiKeyId: "  ",
        hasAppSpecificPassword: true,
      }),
    ).toStrictEqual({ kind: "app-specific-password", appleId: "dev@example.com" });
  });

  it("uses the ASC API key when no app-specific password is set", () => {
    expect(
      resolveIosUploadAuth({
        appleId: "dev@example.com",
        ascApiKeyId: "key-123",
        hasAppSpecificPassword: false,
      }),
    ).toStrictEqual({ kind: "asc-api-key", ascApiKeyId: "key-123" });
  });

  it("returns null when neither auth method is configured", () => {
    expect(
      resolveIosUploadAuth({
        appleId: undefined,
        ascApiKeyId: undefined,
        hasAppSpecificPassword: false,
      }),
    ).toBeNull();
    // Env password set but no appleId and no ASC key → still unusable.
    expect(
      resolveIosUploadAuth({
        appleId: undefined,
        ascApiKeyId: undefined,
        hasAppSpecificPassword: true,
      }),
    ).toBeNull();
  });
});

describe(fallbackPasswordAuth, () => {
  it("degrades to the app-specific password when the pair is configured", () => {
    expect(
      fallbackPasswordAuth({ appleId: "dev@example.com", hasAppSpecificPassword: true }),
    ).toStrictEqual({ kind: "app-specific-password", appleId: "dev@example.com" });
  });

  it("returns null when either half of the pair is missing", () => {
    expect(fallbackPasswordAuth({ appleId: undefined, hasAppSpecificPassword: true })).toBeNull();
    expect(
      fallbackPasswordAuth({ appleId: "dev@example.com", hasAppSpecificPassword: false }),
    ).toBeNull();
  });
});

describe(pickIosUploader, () => {
  const ascAuth = { kind: "asc-api-key", ascApiKeyId: "key-123" } as const;
  const ipaInfo = { buildVersion: "42", shortVersion: "1.2.3" };

  it("picks the Build Upload API when the key, creds, and IPA versions are available", () => {
    expect(
      pickIosUploader({ auth: ascAuth, hasAscCredentials: true, ipaInfo, forceAltool: false }),
    ).toBe("asc-build-upload-api");
  });

  it("falls back to altool for the app-specific-password auth", () => {
    expect(
      pickIosUploader({
        auth: { kind: "app-specific-password", appleId: "dev@example.com" },
        hasAscCredentials: false,
        ipaInfo,
        forceAltool: false,
      }),
    ).toBe("altool");
  });

  it("falls back to altool when the IPA versions could not be read", () => {
    expect(
      pickIosUploader({
        auth: ascAuth,
        hasAscCredentials: true,
        ipaInfo: null,
        forceAltool: false,
      }),
    ).toBe("altool");
    expect(
      pickIosUploader({
        auth: ascAuth,
        hasAscCredentials: true,
        ipaInfo: { buildVersion: "42", shortVersion: undefined },
        forceAltool: false,
      }),
    ).toBe("altool");
  });

  it("falls back to altool when the decrypted credentials are missing", () => {
    expect(
      pickIosUploader({ auth: ascAuth, hasAscCredentials: false, ipaInfo, forceAltool: false }),
    ).toBe("altool");
  });

  it("honors the BETTER_UPDATE_IOS_UPLOADER=altool escape hatch", () => {
    expect(
      pickIosUploader({ auth: ascAuth, hasAscCredentials: true, ipaInfo, forceAltool: true }),
    ).toBe("altool");
  });
});

describe(uploadWithAltoolFallback, () => {
  const MINUTE = 60_000;

  /** Submit while the Build Upload API is down and altool refuses the app `refusals` times. */
  const submitWith = (refusals: number, budgetMillis: number) =>
    Effect.gen(function* () {
      let altoolRuns = 0;
      const running = yield* Effect.forkScoped(
        Effect.result(
          uploadWithAltoolFallback({
            appId: "app-1",
            budgetMillis,
            upload: Effect.fail(new AscBuildUploadUnavailableError({ message: "403" })),
            altool: Effect.suspend(() => {
              altoolRuns += 1;
              return altoolRuns <= refusals
                ? Effect.fail(new CliSubmitError({ code: APP_NOT_READY_CODE, message: "not yet" }))
                : Effect.void;
            }),
          }),
        ),
      );
      while (running.pollUnsafe() === undefined) {
        yield* TestClock.adjust("15 seconds");
      }
      const result = yield* Fiber.join(running);
      return { result, altoolRuns, waited: yield* Clock.currentTimeMillis };
    }).pipe(Effect.provide(makeOutputModeLayer(true)));

  it.effect("waits out a new app when altool stands in for the API", () =>
    Effect.gen(function* () {
      const { result, altoolRuns } = yield* submitWith(2, 30 * MINUTE);
      expect(result).toMatchObject({ _tag: "Success", success: { alreadyUploaded: false } });
      expect(altoolRuns).toBe(3);
    }),
  );

  it.effect("gives the API and altool one budget between them", () =>
    Effect.gen(function* () {
      const { result, altoolRuns, waited } = yield* submitWith(Infinity, 2 * MINUTE);
      expect(result).toMatchObject({ _tag: "Failure", failure: { code: APP_NOT_READY_CODE } });
      // 15 s, 30 s and 60 s of waiting fit in two minutes; the next 120 s do not.
      expect(altoolRuns).toBe(4);
      expect(waited).toBeLessThanOrEqual(2 * MINUTE);
    }),
  );
});

describe(runIosSubmit, () => {
  /** Notes the IPA it was given, and fails when `$ALTOOL_EXIT` says so. */
  const FAKE_XCRUN = `
while [ $# -gt 0 ]; do
  if [ "$1" = "--file" ]; then echo "$2" > "$TOOL_DIR/ipa-path"; cat "$2" > "$TOOL_DIR/ipa"; fi
  shift
done
exit "$ALTOOL_EXIT"`;

  /** Submit through a fake altool; what it was given, and the outcome. */
  const submit = (archive: ArchiveRef, altoolExit: number) =>
    Effect.gen(function* () {
      const tools = yield* fakeTools({
        xcrun: `ALTOOL_EXIT=${String(altoolExit)}\n${FAKE_XCRUN}`,
      });
      vi.stubEnv(APPLE_APP_SPECIFIC_PASSWORD_ENV, "abcd-efgh-ijkl-mnop");
      const result = yield* Effect.result(
        runIosSubmit({
          archive,
          auth: { kind: "app-specific-password", appleId: "dev@example.com" },
          ascCredentials: null,
          config: {
            bundleIdentifier: "com.example.app",
            ascAppId: undefined,
            language: undefined,
            whatToTest: undefined,
            groups: [],
          },
        }),
      );
      return {
        result,
        ipaPath: readFileSync(path.join(tools, "ipa-path"), "utf8").trim(),
        ipa: readFileSync(path.join(tools, "ipa"), "utf8"),
      };
    });

  const serveIpa = Effect.acquireRelease(
    Effect.promise(async () => {
      const server = createServer((_request, response) => response.end("ipa bytes"));
      await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", resolve);
      });
      return server;
    }),
    (server) =>
      Effect.sync(() => {
        server.closeAllConnections();
        server.close();
      }),
  ).pipe(
    Effect.map((server) => `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/x`),
  );

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.live.each([
    { altoolExit: 0, tag: "Success" },
    { altoolExit: 1, tag: "Failure" },
  ])("removes the downloaded IPA after altool exits $altoolExit", ({ altoolExit, tag }) =>
    Effect.gen(function* () {
      const url = yield* serveIpa;
      const { result, ipaPath, ipa } = yield* submit({ source: "url", value: url }, altoolExit);
      expect(result._tag).toBe(tag);
      expect(ipa).toBe("ipa bytes");
      expect(path.extname(ipaPath)).toBe(".ipa");
      expect(existsSync(path.dirname(ipaPath))).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(quietServices)),
  );

  it.live("leaves the user's own IPA alone", () =>
    Effect.gen(function* () {
      const file = path.join(yield* scopedTempDir, "app.ipa");
      writeFileSync(file, "ipa bytes");
      const { ipaPath } = yield* submit({ source: "path", value: file }, 0);
      expect(ipaPath).toBe(file);
      expect(existsSync(file)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(quietServices)),
  );
});
