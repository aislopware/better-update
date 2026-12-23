import path from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import { fakeTools, quietServices } from "../lib/test-fake-tools";
import { distributeMacosApp } from "./macos-distribute";

import type { MacosPackageFormat } from "../lib/macos-packaging";
import type { ApiClient } from "../services/api-client";

const distribute = (format: MacosPackageFormat) =>
  Effect.scoped(
    Effect.gen(function* () {
      const dir = yield* fakeTools({ ditto: "exit 0", tar: "exit 0" });
      return yield* distributeMacosApp({} as unknown as ApiClient, {
        appPath: path.join(dir, "My.app"),
        format,
        outputPath: path.join(dir, `My.${format}`),
        workDir: dir,
        bundleId: "com.example.app",
        application: undefined,
        installer: undefined,
        notarize: undefined,
      });
    }),
  ).pipe(Effect.provide(quietServices));

describe(distributeMacosApp, () => {
  it.effect.each(["zip", "tar.gz"] as const)("needs no certificate for a %s", (format) =>
    Effect.gen(function* () {
      expect(yield* distribute(format)).toMatchObject({ format, notarization: null });
    }),
  );

  it.effect.each([
    ["dmg", "Developer ID Application"],
    ["pkg", "Developer ID Installer"],
  ] as const)("says which certificate a %s is missing", ([format, certificate]) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(distribute(format));
      expect(error.message).toContain(certificate);
    }),
  );
});
