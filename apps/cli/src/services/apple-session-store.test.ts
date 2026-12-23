import { readFile } from "node:fs/promises";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { fakeTools, scopedTempDir } from "../lib/test-fake-tools";
import { AppleSessionStore, AppleSessionStoreLive } from "./apple-session-store";
import { CliRuntime } from "./cli-runtime";

import type { SerializedAppleSession } from "./apple-session-store";

const session = (username: string): SerializedAppleSession => ({
  cookies: { cookies: [{}] } as any,
  username,
});

/** A keychain whose items the keyring API can read but no longer delete, and a fake `security`. */
const setup = Effect.gen(function* () {
  const home = yield* scopedTempDir;
  const tools = yield* fakeTools({ security: 'echo "$@" >> "$TOOL_DIR/calls"' });
  const items = new Map<string, string>();
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      vi.stubGlobal("Bun", {
        secrets: {
          get: async ({ name }: { readonly name: string }) => items.get(name) ?? null,
          set: async ({ name, value }: { readonly name: string; readonly value: string }) => {
            items.set(name, value);
          },
          delete: async () => {
            throw new Error("errSecInvalidOwnerEdit");
          },
        },
      }),
    ),
    () => Effect.sync(() => vi.unstubAllGlobals()),
  );
  const runtime = Layer.succeed(CliRuntime, {
    argv: [],
    platform: "darwin",
    cwd: Effect.succeed(home),
    getEnv: () => Effect.sync(() => undefined),
    homeDirectory: Effect.succeed(home),
    userName: Effect.succeed("test"),
    commandEnvironment: () => Effect.succeed({}),
    setExitCode: () => Effect.void,
  });
  return {
    evicted: Effect.promise(async () => {
      const calls = await readFile(path.join(tools, "calls"), "utf8").catch(() => "");
      return calls.split("\n").filter((line) => line.length > 0);
    }),
    services: AppleSessionStoreLive.pipe(Layer.provide(Layer.merge(runtime, NodeServices.layer))),
  };
});

const eviction = (account: string) =>
  `delete-generic-password -s better-update-apple -a ${account}`;

// Only macOS binds a keychain item to the binary that wrote it.
describe.runIf(process.platform === "darwin")("logging out of an entry of an older binary", () => {
  it.effect("evicts the active account's entry", () =>
    Effect.gen(function* () {
      const { evicted, services } = yield* setup;
      yield* AppleSessionStore.use((store) =>
        store.saveSession(session("Dev@example.com")).pipe(Effect.andThen(store.clearSession)),
      ).pipe(Effect.provide(services));
      expect(yield* evicted).toStrictEqual([eviction("cookie-session:dev@example.com")]);
    }),
  );

  it.effect("evicts every account and the pre-multi-account entry", () =>
    Effect.gen(function* () {
      const { evicted, services } = yield* setup;
      yield* AppleSessionStore.use((store) =>
        store
          .saveSession(session("a@example.com"))
          .pipe(
            Effect.andThen(store.saveSession(session("b@example.com"))),
            Effect.andThen(store.clearAllSessions),
          ),
      ).pipe(Effect.provide(services));
      expect(yield* evicted).toStrictEqual([
        eviction("cookie-session:a@example.com"),
        eviction("cookie-session:b@example.com"),
        eviction("cookie-session"),
      ]);
    }),
  );
});
