import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { ApiClientService } from "../services/api-client";
import { CliRuntime } from "../services/cli-runtime";
import { ConfigStore } from "../services/config-store";
import { resolveTargetUrl } from "./open";

import type { ApiClient } from "../services/api-client";
import type { OpenResource } from "./open";

const WEB_URL = "https://app.example.com";

/** Resolves `resource` in a directory holding `files`; the server knows `proj_1` as `native-app`. */
const resolveIn = (
  files: Readonly<Record<string, string>>,
  resource: OpenResource,
  env: Readonly<Record<string, string>> = {},
) =>
  Effect.gen(function* () {
    // @expo/config wants a real path, and the macOS temp directory is a symlink.
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "bu-open-")));
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(path.join(dir, name), content);
    }
    const api = {
      projects: {
        get: ({ params }: { readonly params: { readonly id: string } }) =>
          params.id === "proj_1"
            ? Effect.succeed({ id: "proj_1", slug: "native-app" })
            : Effect.die(new Error(`unexpected project ${params.id}`)),
      },
    } as unknown as ApiClient;
    const services = Layer.mergeAll(
      NodeServices.layer,
      Layer.succeed(CliRuntime, {
        cwd: Effect.succeed(dir),
        getEnv: (name: string) => Effect.succeed(env[name]),
      } as unknown as typeof CliRuntime.Service),
      Layer.succeed(ConfigStore, {
        getWebUrl: Effect.succeed(WEB_URL),
      } as unknown as typeof ConfigStore.Service),
      Layer.succeed(ApiClientService, {
        get: Effect.succeed(api),
      } as unknown as typeof ApiClientService.Service),
    );
    return yield* resolveTargetUrl(resource).pipe(
      Effect.provide(services),
      Effect.ensuring(
        Effect.sync(() => {
          rmSync(dir, { recursive: true, force: true });
        }),
      ),
    );
  });

const EXPO_PROJECT = {
  "package.json": '{ "name": "x", "version": "1.0.0" }',
  "app.json": '{ "expo": { "name": "My App", "slug": "my-app" } }',
};
const NATIVE_PROJECT = { "eas.json": '{ "projectId": "proj_1" }' };

describe(resolveTargetUrl, () => {
  it.effect.each([
    ["project", "/projects/my-app"],
    ["builds", "/projects/my-app/builds"],
    ["env-vars", "/projects/my-app/environment-variables"],
    ["devices", "/apple-devices"],
  ] as const)("opens %s of an Expo project", ([resource, expected]) =>
    Effect.gen(function* () {
      expect(yield* resolveIn(EXPO_PROJECT, resource)).toBe(`${WEB_URL}${expected}`);
    }),
  );

  it.effect("looks up the slug of a project linked in eas.json", () =>
    Effect.gen(function* () {
      expect(yield* resolveIn(NATIVE_PROJECT, "builds")).toBe(
        `${WEB_URL}/projects/native-app/builds`,
      );
    }),
  );

  it.effect.each([
    ["another slug", '{ "expo": { "name": "My App", "slug": "my-app" } }'],
    ["no slug", '{ "name": "MyApp", "displayName": "My App" }'],
  ] as const)("prefers the eas.json link over an app.json with %s", ([, appJson]) =>
    Effect.gen(function* () {
      const files = { ...EXPO_PROJECT, ...NATIVE_PROJECT, "app.json": appJson };
      expect(yield* resolveIn(files, "builds")).toBe(`${WEB_URL}/projects/native-app/builds`);
    }),
  );

  it.effect("prefers BETTER_UPDATE_PROJECT_ID over the Expo config", () =>
    Effect.gen(function* () {
      const env = { BETTER_UPDATE_PROJECT_ID: "proj_1" };
      expect(yield* resolveIn(EXPO_PROJECT, "project", env)).toBe(`${WEB_URL}/projects/native-app`);
    }),
  );

  it.effect("does not take a package.json name for the project slug", () =>
    Effect.gen(function* () {
      const files = { ...NATIVE_PROJECT, "package.json": '{ "name": "tooling" }' };
      expect(yield* resolveIn(files, "project")).toBe(`${WEB_URL}/projects/native-app`);
    }),
  );

  it.effect.each([
    ["project", ""],
    ["settings", "/settings"],
    ["credentials", "/credentials"],
  ] as const)("opens the organization's %s page when nothing is linked", ([resource, expected]) =>
    Effect.gen(function* () {
      expect(yield* resolveIn({}, resource)).toBe(`${WEB_URL}${expected}`);
    }),
  );

  it.effect("fails for a page that exists only in a project when nothing is linked", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(resolveIn({}, "builds"));
      expect(error).toMatchObject({ _tag: "ProjectNotLinkedError" });
    }),
  );
});
