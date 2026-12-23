import { writeFile } from "node:fs/promises";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { AuthRequiredError, PartialCompletionError } from "../lib/exit-codes";
import { quietServices, scopedTempDir } from "../lib/test-fake-tools";
import { PresignedUploadClient } from "../services/presigned-upload";
import { uploadDesktopArtifacts } from "./desktop-upload";

import type { ApiClient } from "../services/api-client";

const refusal = new AuthRequiredError({ message: "Your login is no longer valid." });

/** Uploads two installers to a server that refuses the login after `accepted` of them. */
const upload = (accepted: number, keptIn?: string) =>
  Effect.gen(function* () {
    const dir = yield* scopedTempDir;
    const artifactPaths = ["App-x64.exe", "App-arm64.msi"].map((name) => path.join(dir, name));
    yield* Effect.promise(async () =>
      Promise.all(artifactPaths.map(async (file) => writeFile(file, "installer"))),
    );
    let reserved = 0;
    const api = {
      builds: {
        reserve: () =>
          Effect.gen(function* () {
            if (reserved === accepted) {
              return yield* refusal;
            }
            reserved += 1;
            return {
              id: `build_${String(reserved)}`,
              uploadUrl: "https://example.com/upload",
              uploadExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
              uploadHeaders: {},
            };
          }),
        complete: ({ params }: { readonly params: { readonly id: string } }) =>
          Effect.succeed({ id: params.id, artifact: {} }),
      },
    } as unknown as ApiClient;
    return yield* uploadDesktopArtifacts(api, {
      platform: "windows",
      artifactPaths,
      keptPaths:
        keptIn === undefined ? [] : artifactPaths.map((file) => `${keptIn}/${path.basename(file)}`),
      profile: { version: "1.0.0", bundleIdentifier: "com.example.app" },
      profileName: "production",
      configDirs: [dir],
      projectId: "project-1",
      gitContext: { dirty: false },
      message: undefined,
    });
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.merge(
        quietServices,
        Layer.succeed(PresignedUploadClient, { putToPresignedUrl: () => Effect.void }),
      ),
    ),
  );

describe(uploadDesktopArtifacts, () => {
  it.effect("fails with the bare refusal while nothing is uploaded, so a login can retry", () =>
    Effect.gen(function* () {
      expect(yield* Effect.flip(upload(0))).toBe(refusal);
    }),
  );

  it.effect("names what was uploaded when a later file fails, and is not retried", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(upload(1));
      expect(error).toBeInstanceOf(PartialCompletionError);
      expect(error).toMatchObject({
        failure: refusal,
        data: { uploaded: [{ id: "build_1" }], notUploaded: ["App-arm64.msi"] },
        detail: expect.stringContaining("App-x64.exe (build_1)"),
      });
    }),
  );

  it.effect("gives the command for the missing files that are kept", () =>
    Effect.gen(function* () {
      expect(yield* Effect.flip(upload(1, "/project/out"))).toMatchObject({
        detail: expect.stringMatching(
          /: better-update builds upload --platform windows --profile production "\/project\/out\/App-arm64\.msi"$/u,
        ),
      });
    }),
  );

  it.effect("says that the files are gone when no copy is kept", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(upload(1));
      expect(error).toMatchObject({
        detail: expect.stringContaining("The files are removed with the build directory."),
      });
      expect(String(error)).toContain("better-update builds delete <id>");
      expect(String(error)).not.toContain("builds upload");
    }),
  );
});
