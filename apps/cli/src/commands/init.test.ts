import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { TestConsole, TestTerminal } from "effect/testing";

import { DEFAULT_PROFILE_NAMES } from "../lib/eas-json";
import { ProjectNotLinkedError } from "../lib/exit-codes";
import { makeInteractiveModeLayer } from "../lib/interactive-mode";
import { makeOutputModeLayer } from "../lib/output-mode";
import { ApiClientService } from "../services/api-client";
import { CliRuntime } from "../services/cli-runtime";
import { linkProject, persistLink, scaffoldBuildProfiles } from "./init";

import type { ApiClient } from "../services/api-client";

const COMMENTED_EAS_JSON = `{
  // linked by hand
  "projectId": "proj_1",
}
`;

/** A project directory, removed by `dispose`, whose `eas.json` holds `content`. */
const makeProject = (content: string) => {
  const dir = mkdtempSync(nodePath.join(tmpdir(), "bu-init-"));
  const filePath = nodePath.join(dir, "eas.json");
  writeFileSync(filePath, content);
  return {
    dir,
    filePath,
    read: () => readFileSync(filePath, "utf8"),
    dispose: Effect.sync(() => {
      rmSync(dir, { recursive: true, force: true });
    }),
  };
};

const services = Layer.mergeAll(NodeServices.layer, makeOutputModeLayer(false));

describe(persistLink, () => {
  it.effect("accepts a commented eas.json that already holds the project id", () => {
    const project = makeProject(COMMENTED_EAS_JSON);
    return Effect.gen(function* () {
      const linked = yield* persistLink(project.dir, "proj_1", false);
      expect(linked).toStrictEqual({ projectId: "proj_1", configPath: project.filePath });
      expect(project.read()).toBe(COMMENTED_EAS_JSON);
      expect(yield* TestConsole.logLines).toStrictEqual([
        "Project already linked. eas.json holds this ID.",
      ]);
    }).pipe(Effect.ensuring(project.dispose), Effect.provide(services));
  });

  it.effect("still refuses a commented eas.json that holds another project id", () => {
    const project = makeProject(COMMENTED_EAS_JSON);
    return Effect.gen(function* () {
      const error = yield* Effect.flip(persistLink(project.dir, "proj_2", false));
      expect(error).toBeInstanceOf(ProjectNotLinkedError);
      expect(error.message).toContain('{"projectId":"proj_2"}');
      expect(project.read()).toBe(COMMENTED_EAS_JSON);
    }).pipe(Effect.ensuring(project.dispose), Effect.provide(services));
  });
});

describe(scaffoldBuildProfiles, () => {
  it.effect("notes the profiles to add by hand when eas.json has comments", () => {
    const project = makeProject(COMMENTED_EAS_JSON);
    return Effect.gen(function* () {
      expect(yield* scaffoldBuildProfiles(project.dir)).toStrictEqual([]);
      expect(project.read()).toBe(COMMENTED_EAS_JSON);
      const lines = yield* TestConsole.logLines;
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("Note: default build profiles were not added.");
      expect(lines[0]).toContain('"production":{"channel":"production"');
    }).pipe(Effect.ensuring(project.dispose), Effect.provide(services));
  });

  it.effect("adds the default profiles to a plain eas.json", () => {
    const project = makeProject('{ "projectId": "proj_1" }');
    return Effect.gen(function* () {
      expect(yield* scaffoldBuildProfiles(project.dir)).toStrictEqual([...DEFAULT_PROFILE_NAMES]);
      expect(JSON.parse(project.read())).toMatchObject({
        projectId: "proj_1",
        build: { production: { channel: "production" } },
      });
    }).pipe(Effect.ensuring(project.dispose), Effect.provide(services));
  });
});

interface StubProject {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly archivedAt: string | null;
}

const project = (id: string, slug: string, archivedAt: string | null = null): StubProject => ({
  id,
  slug,
  name: slug,
  archivedAt,
});

const NOT_FOUND = { _tag: "NotFound", message: "Project not found" };

/** An organization holding `projects`; `getFails` replaces every answer of `get`. */
const makeApi = (projects: readonly StubProject[], getFails?: unknown) => {
  const created: string[] = [];
  const find = (match: (candidate: StubProject) => boolean) => {
    const found = projects.find((candidate) => match(candidate));
    return found === undefined ? Effect.fail(NOT_FOUND) : Effect.succeed(found);
  };
  const api = {
    projects: {
      get: ({ params }: { readonly params: { readonly id: string } }) =>
        getFails === undefined
          ? find((candidate) => candidate.id === params.id)
          : Effect.fail(getFails),
      getBySlug: ({ params }: { readonly params: { readonly slug: string } }) =>
        find((candidate) => candidate.slug === params.slug),
      create: ({ payload }: { readonly payload: { readonly slug: string } }) =>
        Effect.sync(() => {
          created.push(payload.slug);
          return project("proj_new", payload.slug);
        }),
    },
  } as unknown as ApiClient;
  return { api, created };
};

const expoFiles = (options: { readonly projectId?: string; readonly plugin?: string } = {}) => ({
  "package.json": '{ "name": "package-name", "version": "1.0.0" }',
  "app.json": JSON.stringify({
    expo: {
      name: "My App",
      slug: "my-app",
      ...(options.plugin === undefined ? {} : { plugins: [options.plugin] }),
      ...(options.projectId === undefined
        ? {}
        : { extra: { betterUpdate: { projectId: options.projectId } } }),
    },
  }),
});

const dynamicExpoFiles = (easJson: Readonly<Record<string, unknown>>) => ({
  "package.json": '{ "name": "package-name", "version": "1.0.0" }',
  "app.config.js": 'module.exports = { name: "My App", slug: "my-app" };',
  "eas.json": JSON.stringify(easJson),
});

/** Runs `body` in a directory holding `files`, which is removed afterwards. */
const inProject = <Value, Err, Req>(
  files: Readonly<Record<string, string>>,
  body: (dir: string, read: (name: string) => unknown) => Effect.Effect<Value, Err, Req>,
) =>
  Effect.suspend(() => {
    // @expo/config wants a real path, and the macOS temp directory is a symlink.
    const dir = realpathSync(mkdtempSync(nodePath.join(tmpdir(), "bu-init-link-")));
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(nodePath.join(dir, name), content);
    }
    const read = (name: string): unknown =>
      JSON.parse(readFileSync(nodePath.join(dir, name), "utf8"));
    return body(dir, read).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          rmSync(dir, { recursive: true, force: true });
        }),
      ),
    );
  });

const runInit = (
  dir: string,
  api: ApiClient,
  options: { readonly args?: Parameters<typeof linkProject>[0]; readonly answer?: string } = {},
) =>
  Effect.gen(function* () {
    if (options.answer !== undefined) {
      yield* TestTerminal.inputText(options.answer);
    }
    return yield* linkProject(options.args ?? {});
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        TestTerminal.layer(),
        makeOutputModeLayer(false),
        makeInteractiveModeLayer(options.answer !== undefined),
        Layer.succeed(CliRuntime, {
          cwd: Effect.succeed(dir),
        } as unknown as typeof CliRuntime.Service),
        Layer.succeed(ApiClientService, {
          get: Effect.succeed(api),
        } as unknown as typeof ApiClientService.Service),
      ),
    ),
  );

const expoLink = (projectId: string) => ({ expo: { extra: { betterUpdate: { projectId } } } });

describe(linkProject, () => {
  it.effect("links an existing archived project by slug and says that it is read-only", () =>
    inProject(expoFiles(), (dir, read) =>
      Effect.gen(function* () {
        const { api, created } = makeApi([project("proj_1", "my-app", "2026-01-01T00:00:00.000Z")]);
        expect(yield* runInit(dir, api)).toMatchObject({ linked: true, projectId: "proj_1" });
        expect(created).toStrictEqual([]);
        expect(read("app.json")).toMatchObject(expoLink("proj_1"));
        expect((yield* TestConsole.logLines).join("\n")).toContain(
          "better-update projects unarchive proj_1",
        );
      }),
    ),
  );

  it.effect("creates the project when no project has the slug", () =>
    inProject(expoFiles(), (dir, read) =>
      Effect.gen(function* () {
        const { api, created } = makeApi([]);
        yield* runInit(dir, api);
        expect(created).toStrictEqual(["my-app"]);
        expect(read("app.json")).toMatchObject(expoLink("proj_new"));
      }),
    ),
  );

  it.effect.each([
    ["an Expo config", expoFiles({ projectId: "proj_gone" })],
    ["eas.json", { "eas.json": '{ "projectId": "proj_gone" }' }],
  ] as const)("does not replace a link in %s that it cannot find", ([, files]) =>
    inProject(files, (dir) =>
      Effect.gen(function* () {
        const { api, created } = makeApi([]);
        const error = yield* Effect.flip(runInit(dir, api));
        expect(error).toMatchObject({ _tag: "ProjectNotLinkedError" });
        expect(String(error)).toContain("better-update org switch");

        expect(yield* runInit(dir, api, { answer: "n" })).toStrictEqual({ linked: false });
        expect(created).toStrictEqual([]);
        for (const [name, content] of Object.entries(files)) {
          expect(readFileSync(nodePath.join(dir, name), "utf8")).toBe(content);
        }
      }),
    ),
  );

  it.effect("replaces a link it cannot find after a yes", () =>
    inProject(expoFiles({ projectId: "proj_gone" }), (dir, read) =>
      Effect.gen(function* () {
        const { api, created } = makeApi([]);
        yield* runInit(dir, api, { answer: "y" });
        expect(created).toStrictEqual(["my-app"]);
        expect(read("app.json")).toMatchObject(expoLink("proj_new"));
      }),
    ),
  );

  it.effect("stops on any other failure to read the linked project", () =>
    inProject(expoFiles({ projectId: "proj_1" }), (dir) =>
      Effect.gen(function* () {
        const forbidden = { _tag: "Forbidden", message: "No access" };
        const { api, created } = makeApi([], forbidden);
        expect(yield* Effect.flip(runInit(dir, api, { answer: "y" }))).toBe(forbidden);
        expect(created).toStrictEqual([]);
      }),
    ),
  );

  it.effect("fails on an Expo config that does not load, and creates nothing", () =>
    inProject(expoFiles({ plugin: "plugin-that-does-not-exist" }), (dir) =>
      Effect.gen(function* () {
        const { api, created } = makeApi([project("proj_1", "my-app")]);
        for (const args of [{}, { id: "proj_1" }]) {
          const error = yield* Effect.flip(runInit(dir, api, { args }));
          expect(String(error)).toContain("plugin-that-does-not-exist");
        }
        expect(created).toStrictEqual([]);
        expect(existsSync(nodePath.join(dir, "eas.json"))).toBe(false);
      }),
    ),
  );

  it.effect("fails on an invalid eas.json before it creates a project", () =>
    inProject({ "eas.json": '{ "build": {}' }, (dir) =>
      Effect.gen(function* () {
        const { api, created } = makeApi([]);
        const error = yield* Effect.flip(runInit(dir, api));
        expect(String(error)).toContain("eas.json is not valid JSON");
        expect(created).toStrictEqual([]);
        expect(readFileSync(nodePath.join(dir, "eas.json"), "utf8")).toBe('{ "build": {}');
      }),
    ),
  );

  it.effect("updates an eas.json link that would win over the Expo config", () =>
    inProject(
      { ...expoFiles(), "eas.json": '{ "projectId": "proj_other", "build": { "qa": {} } }' },
      (dir, read) =>
        Effect.gen(function* () {
          const { api } = makeApi([project("proj_1", "my-app"), project("proj_other", "other")]);
          yield* runInit(dir, api, { args: { id: "proj_1" } });
          expect(read("app.json")).toMatchObject(expoLink("proj_1"));
          expect(read("eas.json")).toStrictEqual({ projectId: "proj_1", build: { qa: {} } });
        }),
    ),
  );

  it.effect.each([
    ["holds the id", "proj_1", {}],
    ["is updated to the id", "proj_other", { id: "proj_1" }],
  ] as const)("links a dynamic Expo config when eas.json %s", ([, easProjectId, args]) =>
    inProject(dynamicExpoFiles({ projectId: easProjectId }), (dir, read) =>
      Effect.gen(function* () {
        const { api, created } = makeApi([project("proj_1", "my-app")]);
        expect(yield* runInit(dir, api, { args })).toStrictEqual({
          linked: true,
          projectId: "proj_1",
          configPath: nodePath.join(dir, "eas.json"),
          buildProfiles: [...DEFAULT_PROFILE_NAMES],
        });
        expect(created).toStrictEqual([]);
        expect(read("eas.json")).toMatchObject({ projectId: "proj_1", build: { production: {} } });
        expect((yield* TestConsole.logLines).join("\n")).toContain(
          'extra: { betterUpdate: { projectId: "proj_1" } }',
        );
      }),
    ),
  );

  it.effect("fails on a dynamic Expo config when eas.json has no link", () =>
    inProject(dynamicExpoFiles({}), (dir, read) =>
      Effect.gen(function* () {
        const { api } = makeApi([project("proj_1", "my-app")]);
        const error = yield* Effect.flip(runInit(dir, api));
        expect(error).toMatchObject({ _tag: "ProjectNotLinkedError" });
        expect(String(error)).toContain("manually");
        expect(read("eas.json")).toStrictEqual({});
      }),
    ),
  );

  it.effect("keeps a non-Expo link whose project is not named after the directory", () =>
    inProject({ "eas.json": '{ "projectId": "proj_1" }' }, (dir) =>
      Effect.gen(function* () {
        const { api, created } = makeApi([project("proj_1", "native-app")]);
        expect(yield* runInit(dir, api)).toMatchObject({
          linked: true,
          projectId: "proj_1",
          buildProfiles: DEFAULT_PROFILE_NAMES,
        });
        expect(created).toStrictEqual([]);
      }),
    ),
  );
});
