import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import type { Context } from "effect";

import { buildPlistXml } from "../lib/plist";
import { fakeTools, quietServices, scopedTempDir } from "../lib/test-fake-tools";
import { AppleAuth } from "../services/apple-auth";
import { finishMacosBuild, notarizationState } from "./macos-build-finish";

import type { ApiClient } from "../services/api-client";

const RESULT = {
  submissionId: "sub-1",
  stapled: false,
  timedOut: false,
  artifactPath: "/out/My.dmg",
};

describe(notarizationState, () => {
  it("is accepted only on Apple's word", () => {
    expect(notarizationState({ ...RESULT, status: "Accepted" }).status).toBe("accepted");
    expect(notarizationState({ ...RESULT, status: "In Progress" }).status).toBe("pending");
    expect(notarizationState({ ...RESULT, status: "In Progress", timedOut: true }).status).toBe(
      "pending",
    );
    expect(notarizationState(null).status).toBe("skipped");
  });
});

/** Finish an unsigned app, which is re-signed with the profile's `macos.entitlements`. */
const finishWithEntitlements = (content: string | undefined) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* fakeTools({ codesign: "echo 'code object is not signed at all' >&2; exit 1" });
      const root = yield* scopedTempDir;
      const app = path.join(root, "My.app");
      yield* Effect.promise(async () => {
        await mkdir(path.join(app, "Contents"), { recursive: true });
        await writeFile(
          path.join(app, "Contents", "Info.plist"),
          buildPlistXml({ CFBundleIdentifier: "com.example.app" }),
        );
        if (content !== undefined) {
          await writeFile(path.join(root, "app.entitlements"), content);
        }
      });
      return yield* finishMacosBuild({} as unknown as ApiClient, {
        product: { kind: "app", path: app, debugArtifacts: [] },
        profile: {
          distribution: "developer-id",
          artifact: "zip",
          notarize: false,
          universal: false,
          entitlements: "app.entitlements",
        },
        projectRoot: root,
        workDir: root,
        application: {
          certificateId: "cert",
          name: "Developer ID Application: Example Corp (ABCDE12345)",
          hash: "0".repeat(40),
          keychainPath: path.join(root, "test.keychain"),
          teamId: "ABCDE12345",
          serialNumber: "01",
          p12Path: path.join(root, "application.p12"),
          p12Password: "example",
        },
        installer: undefined,
        notaryAuth: undefined,
      });
    }),
  ).pipe(
    Effect.flip,
    Effect.provideService(AppleAuth, {} as unknown as Context.Service.Shape<typeof AppleAuth>),
    Effect.provide(quietServices),
  );

describe(finishMacosBuild, () => {
  it.effect.each([
    ["is missing", undefined, "Could not read"],
    ["is cut short", '<?xml version="1.0"?><plist version="1.0">', "not an entitlements file"],
  ] as const)("names macos.entitlements when the file %s", ([, content, reason]) =>
    Effect.gen(function* () {
      const error = yield* finishWithEntitlements(content);
      expect(error).toMatchObject({ _tag: "CodesignError" });
      expect(error.message).toContain('"macos.entitlements" in eas.json');
      expect(error.message).toContain("app.entitlements");
      expect(error.message).toContain(reason);
    }),
  );
});
