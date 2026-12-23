import path from "node:path";

import { compact, isRecord } from "@better-update/type-guards";
import { FileSystem, Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";

import type { Project } from "@better-update/api";

import { easJsonPath } from "../lib/eas-config";
import {
  ensureDefaultBuildProfiles,
  readEasJsonRaw,
  readEasLinkedProjectId,
  requireUsableEasJson,
  writeEasJsonPatch,
} from "../lib/eas-json";
import { ProjectNotLinkedError } from "../lib/exit-codes";
import { extractSlug } from "../lib/expo-config";
import { writeProjectId } from "../lib/expo-config-write";
import { InteractiveMode } from "../lib/interactive-mode";
import { printHuman } from "../lib/output";
import { optionalFlag } from "../lib/params";
import { readExpoConfigIfPresent } from "../lib/project-link";
import { promptConfirm } from "../lib/prompts";
import { runCommand } from "../lib/run-command";
import { apiClient } from "../services/api-client";
import { CliRuntime } from "../services/cli-runtime";

import type { InteractiveProhibitedError } from "../lib/exit-codes";
import type { ExpoConfig } from "../lib/expo-config";
import type { OutputMode } from "../lib/output-mode";
import type { PromptServices } from "../lib/prompts";
import type { ApiClient } from "../services/api-client";

/** What to do about a link the project already has. */
type LinkState =
  /** Not linked, or the user agreed to replace the link: find or create by slug. */
  | { readonly action: "resolve" }
  /** Linked to this project, which exists in the active organization. */
  | { readonly action: "keep"; readonly project: typeof Project.Type }
  | { readonly action: "abort" };

/**
 * Check the project already linked as `linkedId`. Replacing the link needs a
 * yes: the server answers "not found" for a project of another organization
 * too, and re-linking there sends every later publish to an empty project. Any
 * other failure says nothing about the link and stops the command.
 */
const checkExistingLink = (
  api: ApiClient,
  linkedId: string,
  /** `undefined` when the slug would only be guessed from a package or directory name. */
  wantedSlug: string | undefined,
): Effect.Effect<
  LinkState,
  | Effect.Error<ReturnType<ApiClient["projects"]["get"]>>
  | InteractiveProhibitedError
  | ProjectNotLinkedError,
  OutputMode | PromptServices
> =>
  Effect.gen(function* () {
    const mode = yield* InteractiveMode;
    const project = yield* api.projects
      .get({ params: { id: linkedId } })
      .pipe(Effect.catchTag("NotFound", () => Effect.succeed(undefined)));

    if (project !== undefined && (wantedSlug === undefined || project.slug === wantedSlug)) {
      return { action: "keep", project };
    }

    if (project === undefined) {
      const problem = `This directory is linked to project "${linkedId}", which was deleted or belongs to another organization than the active one.`;
      const advice =
        "Switch with `better-update org switch`, or replace the link with `better-update init --id <projectId>`.";
      if (!mode.allow) {
        return yield* new ProjectNotLinkedError({ message: `${problem} ${advice}` });
      }
      yield* printHuman(`${problem}\n${advice}`);
    } else {
      yield* printHuman(
        `Linked projectId "${linkedId}" points to slug "${project.slug}" but local slug is "${wantedSlug}".`,
      );
      if (!mode.allow) {
        yield* printHuman("Re-running in interactive mode would prompt to overwrite. Aborting.");
        return { action: "abort" };
      }
    }

    const overwrite = yield* promptConfirm("Overwrite local projectId with a fresh link by slug?", {
      initialValue: false,
    });
    return { action: overwrite ? "resolve" : "abort" };
  });

/** The project with `slug` in the active organization, archived ones included; created if absent. */
const findOrCreateProject = (api: ApiClient, name: string, slug: string) =>
  Effect.gen(function* () {
    const existing = yield* api.projects
      .getBySlug({ params: { slug } })
      .pipe(Effect.catchTag("NotFound", () => Effect.succeed(undefined)));
    if (existing !== undefined) {
      yield* printHuman(`Found existing project: ${existing.name} (${existing.id})`);
      return existing;
    }
    yield* printHuman("No existing project found. Creating new project...");
    const created = yield* api.projects.create({ payload: { name, slug } });
    yield* printHuman(`Created project: ${created.name} (${created.id})`);
    return created;
  });

/** kebab-case a project name into a default slug (lowercase, non-alnum → `-`). */
const slugify = (value: string): string =>
  value
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "");

/** Best-effort `name` from the local package.json, or undefined when absent. */
const readPackageJsonName = (
  projectRoot: string,
): Effect.Effect<string | undefined, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const content = yield* fs
      .readFileString(path.join(projectRoot, "package.json"))
      .pipe(Effect.orElseSucceed(() => ""));
    if (content.length === 0) {
      return undefined;
    }
    const parsed = yield* Effect.try((): unknown => JSON.parse(content)).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    const name = isRecord(parsed) ? parsed["name"] : undefined;
    return typeof name === "string" && name.length > 0 ? name : undefined;
  });

/**
 * Resolve the project `name` + `slug` used to create/find the server project.
 * Expo projects derive both from the Expo config (slug is required, matching the
 * prior behavior); build-system-neutral projects derive from
 * `--name`/`--slug` > package.json `name` > directory name.
 */
const resolveNameAndSlug = (
  args: { readonly name?: string | undefined; readonly slug?: string | undefined },
  projectRoot: string,
  expoConfig: Option.Option<ExpoConfig>,
): Effect.Effect<
  { readonly name: string; readonly slug: string },
  ProjectNotLinkedError,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    if (Option.isSome(expoConfig)) {
      const config = expoConfig.value;
      const slug = yield* extractSlug(config);
      return { name: config.name ?? config.slug ?? slug, slug };
    }
    const pkgName = yield* readPackageJsonName(projectRoot);
    const name = args.name ?? pkgName ?? path.basename(projectRoot);
    const slug = args.slug ?? slugify(name);
    if (slug.length === 0) {
      return yield* new ProjectNotLinkedError({
        message: "Could not derive a project slug. Pass --slug to link this project.",
      });
    }
    return { name, slug };
  });

/**
 * Persist the resolved project id: into the Expo config (`extra.betterUpdate`)
 * when an Expo project is present, otherwise as `eas.json`'s top-level
 * `projectId` extension key. An id that an Expo project also has in `eas.json`
 * is updated first, because it wins over the Expo config; the project is then
 * linked, so an Expo config that cannot be written (a dynamic one) is a note
 * and not a failure. An `eas.json` that already holds this id is not written: a
 * file with comments would refuse a write that changes nothing.
 */
export const persistLink = (projectRoot: string, projectId: string, hasExpoConfig: boolean) =>
  Effect.gen(function* () {
    const easProjectId = yield* readEasLinkedProjectId(projectRoot);
    if (hasExpoConfig) {
      if (easProjectId !== undefined && easProjectId !== projectId) {
        yield* writeEasJsonPatch(projectRoot, { projectId });
        yield* printHuman("Updated the projectId in eas.json, which wins over your Expo config.");
      }
      const writeResult = yield* writeProjectId(projectRoot, projectId).pipe(
        Effect.catchTag("ProjectNotLinkedError", (error) =>
          easProjectId === undefined
            ? Effect.fail(error)
            : printHuman(
                `Project linked by the projectId in eas.json. The Expo config was not changed: ${error.message}`,
              ).pipe(Effect.as(undefined)),
        ),
      );
      if (writeResult === undefined) {
        return { projectId, configPath: easJsonPath(projectRoot) };
      }
      const target = writeResult.configPath
        ? path.relative(projectRoot, writeResult.configPath)
        : "your Expo config";
      yield* printHuman(`Project linked successfully. ID saved to ${target}.`);
      if (writeResult.type === "warn" && writeResult.message) {
        yield* printHuman(`Note: ${writeResult.message}`);
      }
      return { projectId, ...compact({ configPath: writeResult.configPath }) };
    }
    if (easProjectId === projectId) {
      const configPath = easJsonPath(projectRoot);
      yield* printHuman(
        `Project already linked. ${path.relative(projectRoot, configPath)} holds this ID.`,
      );
      return { projectId, configPath };
    }
    const filePath = yield* writeEasJsonPatch(projectRoot, { projectId });
    yield* printHuman(
      `Project linked successfully. ID saved to ${path.relative(projectRoot, filePath)}.`,
    );
    return { projectId, configPath: filePath };
  });

/**
 * Scaffold the default `eas.json` build profiles after linking so a freshly
 * `init`ed project can `build` straight away. Only acts when no `build` section
 * exists yet — a project that already defines profiles is left untouched (run
 * `build configure` to top those up). Use `build configure` to re-scaffold.
 * The link is already saved here, so an `eas.json` that cannot be written is a
 * note, not a failed `init`.
 */
export const scaffoldBuildProfiles = (projectRoot: string) =>
  Effect.gen(function* () {
    const existing = yield* readEasJsonRaw(projectRoot);
    const existingBuild = isRecord(existing?.["build"]) ? existing["build"] : {};
    if (Object.keys(existingBuild).length > 0) {
      return [];
    }
    const result = yield* ensureDefaultBuildProfiles(projectRoot);
    yield* printHuman(
      `Scaffolded eas.json with default build profiles: ${result.added.join(", ")}.`,
    );
    return result.added;
  }).pipe(
    Effect.catchTag("ProjectNotLinkedError", (error) =>
      printHuman(`Note: default build profiles were not added. ${error.message}`).pipe(
        Effect.as([]),
      ),
    ),
  );

const linkAndScaffold = (
  projectRoot: string,
  project: typeof Project.Type,
  hasExpoConfig: boolean,
) =>
  Effect.gen(function* () {
    if (project.archivedAt !== null) {
      yield* printHuman(
        `Note: "${project.name}" is archived and read-only. Run \`better-update projects unarchive ${project.id}\` before you publish.`,
      );
    }
    const linked = yield* persistLink(projectRoot, project.id, hasExpoConfig);
    const buildProfiles = yield* scaffoldBuildProfiles(projectRoot);
    return { linked: true as const, ...linked, buildProfiles };
  });

export const linkProject = (args: {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly slug?: string | undefined;
}) =>
  Effect.gen(function* () {
    const runtime = yield* CliRuntime;
    const projectRoot = yield* runtime.cwd;
    // Both files are written at the end; one that cannot be read stops the
    // command here, before a project is created on the server.
    yield* requireUsableEasJson(projectRoot);
    const expoConfig = yield* readExpoConfigIfPresent(projectRoot);
    const hasExpoConfig = Option.isSome(expoConfig);
    const api = yield* apiClient;

    // --id branch: skip slug lookup, link by explicit ID; name comes from the server.
    if (args.id !== undefined && args.id.length > 0) {
      const project = yield* api.projects.get({ params: { id: args.id } });
      yield* printHuman(`Linking project: ${project.name} (${project.id})`);
      return yield* linkAndScaffold(projectRoot, project, hasExpoConfig);
    }

    const { name, slug } = yield* resolveNameAndSlug(args, projectRoot, expoConfig);
    yield* printHuman(`Linking project: ${name} (${slug})`);

    // Same precedence as `readProjectId`.
    const expoProjectId = Option.getOrUndefined(expoConfig)?.extra?.betterUpdate?.projectId;
    const linkedId = (yield* readEasLinkedProjectId(projectRoot)) ?? expoProjectId;
    const slugIsExplicit = hasExpoConfig || args.slug !== undefined || args.name !== undefined;
    const state: LinkState =
      typeof linkedId === "string" && linkedId.length > 0
        ? yield* checkExistingLink(api, linkedId, slugIsExplicit ? slug : undefined)
        : { action: "resolve" };
    if (state.action === "abort") {
      return { linked: false as const };
    }
    if (state.action === "keep" && state.project.id === expoProjectId) {
      const { project } = state;
      yield* printHuman(`Already linked to "${project.name}" (${project.id}). Nothing to do.`);
      return { linked: false as const };
    }

    const project =
      state.action === "keep" ? state.project : yield* findOrCreateProject(api, name, slug);
    return yield* linkAndScaffold(projectRoot, project, hasExpoConfig);
  });

export const initCommand = Command.make(
  "init",
  {
    id: Flag.String("id").pipe(
      Flag.withDescription("Link by explicit project ID (skips slug lookup / project creation)"),
      optionalFlag,
    ),
    name: Flag.String("name").pipe(
      Flag.withDescription(
        "Project name (non-Expo projects; defaults to package.json name or directory name)",
      ),
      optionalFlag,
    ),
    slug: Flag.String("slug").pipe(
      Flag.withDescription(
        "Project slug (non-Expo projects; defaults to a kebab-case of the name)",
      ),
      optionalFlag,
    ),
  },
  (args) => linkProject(args).pipe(runCommand({ json: "value" })),
).pipe(
  Command.withDescription(
    "Link the local project to a better-update project (Expo or any build system)",
  ),
);
