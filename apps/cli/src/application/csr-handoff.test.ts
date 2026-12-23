import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { CredentialValidationError } from "../lib/exit-codes";
import { CliRuntime } from "../services/cli-runtime";
import { createPendingRequest, importIssuedCertificate, listPendingRequests } from "./csr-handoff";

import type { ApiClient } from "../services/api-client";

const withHome = <Value, Err, Req>(
  use: (home: string) => Effect.Effect<Value, Err, CliRuntime | Req>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => mkdtempSync(path.join(tmpdir(), "csr-handoff-test-"))),
    (home) =>
      use(home).pipe(
        Effect.provide(
          Layer.succeed(CliRuntime, {
            argv: [],
            platform: "linux",
            cwd: Effect.succeed(home),
            // undefined is the success value of getEnv
            getEnv: () => Effect.succeed(undefined),
            homeDirectory: Effect.succeed(home),
            userName: Effect.succeed("test"),
            commandEnvironment: () => Effect.succeed({}),
            setExitCode: () => Effect.void,
          }),
        ),
      ),
    (home) => Effect.sync(() => rmSync(home, { recursive: true, force: true })),
  );

const request = (csrPath: string) =>
  createPendingRequest({
    purpose: "developer-id-application",
    commonName: "Jane Example",
    email: "jane@example.com",
    csrPath,
  });

describe("credentials csr file errors", () => {
  it.live("names an --output that cannot be written and keeps no key for it", () =>
    withHome((home) =>
      Effect.gen(function* () {
        const csrPath = path.join(home, "missing", "request.csr");
        const error = yield* Effect.flip(request(csrPath));
        expect(error).toBeInstanceOf(CredentialValidationError);
        expect(error.message).toContain(csrPath);
        expect(yield* listPendingRequests).toStrictEqual([]);
        expect(existsSync(path.join(home, ".better-update"))).toBe(false);
      }),
    ),
  );

  it.live("keeps the key and the request together when both can be written", () =>
    withHome((home) =>
      Effect.gen(function* () {
        const csrPath = path.join(home, "request.csr");
        const { keyPath, fingerprint } = yield* request(csrPath);
        expect(existsSync(csrPath)).toBe(true);
        expect(existsSync(keyPath)).toBe(true);
        expect(yield* listPendingRequests).toMatchObject([{ fingerprint, csrPath }]);
      }),
    ),
  );

  it.live("names a .cer path that does not exist", () =>
    withHome((home) =>
      Effect.gen(function* () {
        const cerPath = path.join(home, "missing.cer");
        // The file is read first, so neither the API nor the vault is reached.
        const error = yield* Effect.flip(
          importIssuedCertificate({} as ApiClient, {
            cerPath,
            name: undefined,
          }) as Effect.Effect<unknown, CredentialValidationError, CliRuntime>,
        );
        expect(error).toBeInstanceOf(CredentialValidationError);
        expect(error.message).toContain(cerPath);
      }),
    ),
  );
});
