import { open } from "node:fs/promises";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";
import { TestConsole } from "effect/testing";

import { makeTestVault, testCommandServices } from "../../lib/test-vault";
import { AuthStore } from "../../services/auth-store";
import { ConfigStore } from "../../services/config-store";
import { downloadCommand } from "./download";

import type { ApiClient } from "../../services/api-client";

const modeOf = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { mode } = yield* fs.stat(file);
    return (mode % 0o1000).toString(8);
  });

/** Runs `credentials download` against a vault whose every credential holds `new`. */
const download = (params: {
  readonly projectRoot: string;
  readonly type: string;
  readonly output: string;
}) =>
  Effect.gen(function* () {
    const { projectRoot, type, output } = params;
    const vault = yield* makeTestVault;
    const keystore = yield* vault.seal("keystore", {
      keystoreBase64: "bmV3",
      keystorePassword: "example",
      keyPassword: "example",
    });
    const { id: ascApiKeyId, ...ascKey } = yield* vault.seal("asc-api-key", { p8Pem: "new" });
    const api = {
      ...vault.api,
      androidUploadKeystores: {
        download: () => Effect.succeed({ ...keystore, keyAlias: "upload" }),
      },
      ascApiKeys: {
        getCredentials: () =>
          Effect.succeed({ ...ascKey, ascApiKeyId, keyId: "ABCDE12345", issuerId: null }),
      },
      appleProvisioningProfiles: {
        download: () => Effect.succeed({ id: "profile-1", profileBase64: "bmV3" }),
      },
    } as unknown as ApiClient;
    yield* Command.runWith(downloadCommand, { version: "0.0.0" })([
      "credential-1",
      "--type",
      type,
      "--output",
      output,
    ]).pipe(
      Effect.provide(
        Layer.mergeAll(
          testCommandServices({ projectRoot, api, privateKey: vault.privateKey }),
          Layer.succeed(AuthStore, {} as unknown as typeof AuthStore.Service),
          Layer.succeed(ConfigStore, {} as unknown as typeof ConfigStore.Service),
          FetchHttpClient.layer,
        ),
      ),
    );
  });

describe("credentials download", () => {
  it.effect.each([
    { type: "keystore", existing: false, mode: "600" },
    { type: "asc-api-key", existing: false, mode: "600" },
    { type: "keystore", existing: true, mode: "600" },
    { type: "asc-api-key", existing: true, mode: "600" },
    // Not a secret: whoever builds the app may read it.
    { type: "provisioning-profile", existing: true, mode: "644" },
  ])("writes a $type with mode $mode (over a 0644 file: $existing)", ({ type, existing, mode }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const projectRoot = yield* fs.makeTempDirectoryScoped();
      const output = path.join(projectRoot, "secret");
      if (existing) {
        yield* fs.writeFileString(output, "old");
        yield* fs.chmod(output, 0o644);
      }
      yield* download({ projectRoot, type, output });
      expect(yield* fs.readFileString(output)).toBe("new");
      expect(yield* modeOf(output)).toBe(mode);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps the details out of a credential written to a descriptor", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const projectRoot = yield* fs.makeTempDirectoryScoped();
      const target = path.join(projectRoot, "secret");
      const descriptor = yield* Effect.acquireRelease(
        Effect.promise(async () => open(target, "a")),
        (handle) => Effect.promise(async () => handle.close()),
      );
      yield* download({
        projectRoot,
        type: "keystore",
        output: `/dev/fd/${String(descriptor.fd)}`,
      });
      expect(yield* fs.readFileString(target)).toBe("new");
      expect(yield* TestConsole.logLines).toStrictEqual([]);
      expect((yield* TestConsole.errorLines).join("\n")).toMatch(/Keystore password +example/u);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
