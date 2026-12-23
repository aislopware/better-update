import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

import { buildRollbackDirectiveBody } from "@better-update/expo-protocol";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { AuthRequiredError, PartialCompletionError, UpdateRollbackError } from "../lib/exit-codes";
import { makeInteractiveModeLayer } from "../lib/interactive-mode";
import { OutputModeLive } from "../lib/output-mode";
import { failureError } from "../lib/test-utils";
import { ApiClientService } from "../services/api-client";
import { CliRuntime } from "../services/cli-runtime";
import { DeviceUnlockMemoLive } from "../services/device-unlock-memo";
import { IdentityStore } from "../services/identity-store";
import { runUpdateRollback } from "./update-rollback";

import type { ApiClient } from "../services/api-client";
import type { RollbackCreated } from "./update-rollback";

// nativeVersion: iOS resolves 2.0.0(12), Android 2.0.0(34).
const nativeVersionAppJson = {
  expo: {
    name: "Rollback Test App",
    slug: "rollback-test-app",
    version: "2.0.0",
    runtimeVersion: { policy: "nativeVersion" },
    ios: { bundleIdentifier: "com.example.rollback", buildNumber: "12" },
    android: { package: "com.example.rollback", versionCode: 34 },
    extra: { betterUpdate: { projectId: "proj_example" } },
  },
};

const setupProject = () => {
  // realpathSync: @expo/config rejects symlinked project roots on macOS.
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "update-rollback-test-")));
  writeFileSync(path.join(dir, "app.json"), JSON.stringify(nativeVersionAppJson, null, 2));
  writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "update-rollback-test", version: "1.0.0" }, null, 2),
  );
  return { dir, dispose: () => rmSync(dir, { recursive: true, force: true }) };
};

interface Existing {
  readonly platform: "ios" | "android";
  readonly runtimeVersion: string;
  readonly isRollback?: boolean;
}

// What branch "production" already serves; a rollback target outside it warns.
const SERVED: readonly Existing[] = [
  { platform: "ios", runtimeVersion: "2.0.0(12)" },
  { platform: "android", runtimeVersion: "2.0.0(34)" },
  { platform: "ios", runtimeVersion: "1.9.0(11)" },
];

const makeApi = (
  created: Record<string, unknown>[],
  served: readonly Existing[] | "fail",
  androidFailure?: unknown,
): ApiClient =>
  ({
    updates: {
      create: ({ payload }: { readonly payload: Record<string, unknown> }) =>
        Effect.suspend(() => {
          if (androidFailure !== undefined && payload["platform"] === "android") {
            return Effect.fail(androidFailure);
          }
          created.push(payload);
          return Effect.succeed({
            id: `upd_${String(payload["platform"])}`,
            createdAt: `2026-06-01T00:00:0${String(created.length)}.000Z`,
          });
        }),
      list: ({
        query,
      }: {
        readonly query: { readonly platform?: string; readonly runtimeVersion?: string };
      }) => {
        if (served === "fail") {
          return Effect.fail(new Error("list unavailable"));
        }
        const items = served
          .filter(
            (update) =>
              (query.platform === undefined || update.platform === query.platform) &&
              (query.runtimeVersion === undefined ||
                update.runtimeVersion === query.runtimeVersion),
          )
          .map((update) => ({
            platform: update.platform,
            runtimeVersion: update.runtimeVersion,
            isRollback: update.isRollback ?? false,
          }));
        return Effect.succeed({ items, total: items.length, page: 1, limit: 100 });
      },
    },
    branches: {
      list: () =>
        Effect.succeed({
          items: [{ id: "br_example", name: "production" }],
          total: 1,
          page: 1,
          limit: 100,
        }),
    },
    "env-vars": { export: () => Effect.succeed({ items: [] }) },
  }) as unknown as ApiClient;

// `bunx expo config --json` stub; runtime versions come from the static app.json.
const stubSpawnerLayer = Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, {
  string: () => Effect.succeed("{}"),
} as unknown as ChildProcessSpawner.ChildProcessSpawner["Service"]);

const layers = (dir: string, api: ApiClient) =>
  Layer.mergeAll(
    Layer.succeed(ApiClientService, {
      get: Effect.succeed(api),
      exchangeOneTimeToken: () => Effect.succeed("test-session-token"),
      listOrganizations: Effect.succeed([]),
      setActiveOrganization: () => Effect.void,
    }),
    Layer.succeed(CliRuntime, {
      argv: [],
      platform: process.platform,
      cwd: Effect.succeed(dir),
      getEnv: (name: string) => Effect.sync(() => process.env[name]),
      homeDirectory: Effect.succeed(dir),
      userName: Effect.succeed("test"),
      commandEnvironment: () => Effect.succeed({}),
      setExitCode: () => Effect.void,
    }),
    NodeServices.layer,
    stubSpawnerLayer,
    makeInteractiveModeLayer(false),
    OutputModeLive,
    DeviceUnlockMemoLive,
    Layer.succeed(IdentityStore, {
      load: Effect.sync(() => null),
      save: () => Effect.void,
      clear: Effect.void,
    }),
  );

const rollback = (
  options: Partial<Parameters<typeof runUpdateRollback>[0]>,
  onCreated?: (created: RollbackCreated) => Effect.Effect<void>,
  served: readonly Existing[] | "fail" = SERVED,
  androidFailure?: unknown,
) => {
  const project = setupProject();
  const created: Record<string, unknown>[] = [];
  const originalCwd = process.cwd();
  process.chdir(project.dir);
  const effect = runUpdateRollback({
    branch: "production",
    branchId: undefined,
    platform: "all",
    environment: "production",
    message: undefined,
    commitTime: undefined,
    directiveBodyFile: undefined,
    signatureFile: undefined,
    certificateChainFile: undefined,
    privateKeyPath: undefined,
    runtimeVersion: undefined,
    targets: undefined,
    onCreated,
    ...options,
  }).pipe(
    Effect.provide(layers(project.dir, makeApi(created, served, androidFailure))),
    Effect.ensuring(
      Effect.sync(() => {
        process.chdir(originalCwd);
        project.dispose();
      }),
    ),
  );
  return { effect, created };
};

describe(runUpdateRollback, () => {
  it.effect("resolves each platform's own runtime by default", () => {
    const { effect, created } = rollback({});
    return Effect.gen(function* () {
      yield* effect;
      expect(
        created.map((payload) => [payload["platform"], payload["runtimeVersion"]]),
      ).toStrictEqual([
        ["ios", "2.0.0(12)"],
        ["android", "2.0.0(34)"],
      ]);
    });
  });

  // A date from this machine could be behind a live update that came from a
  // machine with a fast clock, and the server would refuse the rollback.
  it.effect("lets the server date an unsigned rollback and reports its times", () => {
    const { effect, created } = rollback({});
    return Effect.gen(function* () {
      const result = yield* effect;
      expect(created.filter((payload) => "directiveBody" in payload)).toStrictEqual([]);
      expect(result.results.map((entry) => entry.commitTime)).toStrictEqual([
        "2026-06-01T00:00:01.000Z",
        "2026-06-01T00:00:02.000Z",
      ]);
      expect(result.commitTime).toBe("2026-06-01T00:00:02.000Z");
    });
  });

  it.effect("sends a directive dated with --commit-time", () => {
    const { effect, created } = rollback({
      platform: "ios",
      commitTime: "2026-06-01T07:00:00+07:00",
    });
    return Effect.gen(function* () {
      yield* effect;
      expect(created).toMatchObject([
        { directiveBody: buildRollbackDirectiveBody("2026-06-01T00:00:00.000Z") },
      ]);
    });
  });

  // By name, the directive would go through the channel of that name, which may
  // serve another branch.
  it.effect("targets the branch by the caller's id, else by the id of that name", () =>
    Effect.gen(function* () {
      const byCaller = rollback({ platform: "ios", branchId: "br_caller" });
      yield* byCaller.effect;
      expect(byCaller.created).toMatchObject([{ branchId: "br_caller", branch: "production" }]);
      const byName = rollback({ platform: "ios" });
      yield* byName.effect;
      expect(byName.created).toMatchObject([{ branchId: "br_example", branch: "production" }]);
      const unknown = rollback({ platform: "ios", branch: "new-branch" });
      yield* unknown.effect;
      expect(unknown.created[0]).not.toHaveProperty("branchId");
    }),
  );

  it.effect("reports the directive that is live when the next platform fails", () => {
    const { effect, created } = rollback(
      { environment: "staging" },
      undefined,
      SERVED,
      new Error("mid-rollout"),
    );
    return Effect.gen(function* () {
      const error = failureError(yield* Effect.exit(effect));
      expect(error).toBeInstanceOf(PartialCompletionError);
      expect(error).toMatchObject({
        failure: { _tag: "UpdateRollbackError" },
        data: {
          published: [{ platform: "ios", updateId: "upd_ios", groupId: created[0]?.["groupId"] }],
          failedPlatform: "android",
        },
      });
      expect(error?.message).toContain("Failed to create android rollback: mid-rollout");
      expect(error?.message).toContain(
        'update rollback --branch "production" --platform android --runtime-version "2.0.0(34)" --environment "staging"',
      );
    });
  });

  it.effect("fails plainly when nothing is live, and never hides a refused login", () =>
    Effect.gen(function* () {
      const android = { platform: "android" } as const;
      const failed = rollback(android, undefined, SERVED, new Error("offline"));
      expect(failureError(yield* Effect.exit(failed.effect))).toBeInstanceOf(UpdateRollbackError);
      const refused = new AuthRequiredError({ message: "Your login is no longer valid." });
      const expired = rollback(android, undefined, SERVED, refused);
      expect(failureError(yield* Effect.exit(expired.effect))).toBe(refused);
    }),
  );

  it.effect("refuses one --runtime-version for platforms on different runtimes", () => {
    const { effect, created } = rollback({ runtimeVersion: "2.0.0(12)" });
    return Effect.gen(function* () {
      const error = failureError(yield* Effect.exit(effect));
      expect(error).toBeInstanceOf(UpdateRollbackError);
      expect(error?.message).toContain("ios 2.0.0(12), android 2.0.0(34)");
      expect(error?.message).toContain("--platform");
      expect(created).toStrictEqual([]);
    });
  });

  it.effect("applies --runtime-version to a single --platform", () => {
    const { effect, created } = rollback({ platform: "ios", runtimeVersion: "1.9.0(11)" });
    return Effect.gen(function* () {
      yield* effect;
      expect(created).toMatchObject([{ platform: "ios", runtimeVersion: "1.9.0(11)" }]);
    });
  });

  it.effect("targets roll back exactly those platforms and runtimes, reporting each", () => {
    const reported: RollbackCreated[] = [];
    const { effect, created } = rollback({ targets: { android: "1.0.0(7)" } }, (entry) =>
      Effect.sync(() => {
        reported.push(entry);
      }),
    );
    return Effect.gen(function* () {
      const result = yield* effect;
      expect(created).toMatchObject([{ platform: "android", runtimeVersion: "1.0.0(7)" }]);
      expect(reported).toStrictEqual([
        { platform: "android", updateId: "upd_android", groupId: result.groupId },
      ]);
    });
  });

  // The reported footgun: the checkout resolves a runtime the branch has no
  // update on, so the directive would reach nobody running an update.
  it.effect("warns, naming the runtimes the branch serves, when a target has no update", () => {
    const { effect, created } = rollback({ platform: "ios" }, undefined, [
      { platform: "ios", runtimeVersion: "2.1.0(13)" },
    ]);
    return Effect.gen(function* () {
      const result = yield* effect;
      expect(created).toMatchObject([{ platform: "ios", runtimeVersion: "2.0.0(12)" }]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toContain("no ios update on runtime version 2.0.0(12)");
      expect(result.warnings[0]).toContain("2.1.0(13)");
      expect(result.warnings[0]).toContain("--runtime-version");
    });
  });

  // A directive an earlier rollback put on this runtime reaches nobody new.
  it.effect("a rollback directive on the target runtime does not count as an update", () => {
    const { effect } = rollback({ platform: "ios" }, undefined, [
      { platform: "ios", runtimeVersion: "2.0.0(12)", isRollback: true },
      { platform: "ios", runtimeVersion: "2.1.0(13)" },
    ]);
    return Effect.gen(function* () {
      const { warnings } = yield* effect;
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("no ios update on runtime version 2.0.0(12)");
      expect(warnings[0]).toContain("updates are on 2.1.0(13)");
    });
  });

  it.effect("a platform the branch never served suggests --platform", () => {
    const { effect, created } = rollback({}, undefined, [
      { platform: "ios", runtimeVersion: "2.0.0(12)" },
    ]);
    return Effect.gen(function* () {
      const { warnings } = yield* effect;
      expect(created).toHaveLength(2);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("has no android updates");
      expect(warnings[0]).toContain("--platform");
    });
  });

  it.effect("a failed check warns and still publishes the rollback", () => {
    const { effect, created } = rollback({}, undefined, "fail");
    return Effect.gen(function* () {
      const { warnings } = yield* effect;
      expect(created).toHaveLength(2);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("could not check the branch's updates");
    });
  });

  it.effect("does not warn when every target has an update on the branch", () => {
    const { effect } = rollback({});
    return Effect.gen(function* () {
      expect((yield* effect).warnings).toStrictEqual([]);
    });
  });

  it.effect("exact targets skip the check (they come from the branch's own updates)", () => {
    const { effect } = rollback({ targets: { ios: "9.9.9(1)" } }, undefined, []);
    return Effect.gen(function* () {
      expect((yield* effect).warnings).toStrictEqual([]);
    });
  });
});
