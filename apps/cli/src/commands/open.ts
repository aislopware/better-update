import { Effect, Option } from "effect";
import { Argument, Command } from "effect/cli";

import { openUrl } from "../lib/open-url";
import { printHuman } from "../lib/output";
import { optionalArgument } from "../lib/params";
import { readExpoConfigIfPresent, readProjectId, readProjectIdOverride } from "../lib/project-link";
import { runCommand } from "../lib/run-command";
import { apiClient } from "../services/api-client";
import { CliRuntime } from "../services/cli-runtime";
import { ConfigStore } from "../services/config-store";

/**
 * Where each resource's page lives in the web console: under the project, under
 * the organization, or both. Keep in step with `apps/web/src/routes`.
 */
const RESOURCE_PAGES = {
  project: { path: "", scope: "both" },
  builds: { path: "/builds", scope: "project" },
  updates: { path: "/updates", scope: "project" },
  channels: { path: "/channels", scope: "project" },
  branches: { path: "/branches", scope: "project" },
  credentials: { path: "/credentials", scope: "both" },
  devices: { path: "/apple-devices", scope: "organization" },
  "env-vars": { path: "/environment-variables", scope: "both" },
  settings: { path: "/settings", scope: "both" },
} as const;

const RESOURCES = [
  "project",
  "builds",
  "updates",
  "channels",
  "branches",
  "credentials",
  "devices",
  "env-vars",
  "settings",
] as const satisfies readonly (keyof typeof RESOURCE_PAGES)[];

export type OpenResource = (typeof RESOURCES)[number];

/**
 * Slug of the linked project, looked up by its id. Only when the Expo config is
 * the sole link is that config's slug used, which needs no network call: beside
 * another link it may name another project, and `@expo/config` makes a slug up
 * from `name` for a bare React Native `app.json`.
 */
const linkedProjectSlug = Effect.gen(function* () {
  const override = yield* readProjectIdOverride;
  if (override === undefined) {
    const runtime = yield* CliRuntime;
    const expoConfig = yield* readExpoConfigIfPresent(yield* runtime.cwd).pipe(
      // `readProjectId` below reports the same broken config.
      Effect.orElseSucceed(() => Option.none()),
    );
    const slug = Option.getOrUndefined(expoConfig)?.slug;
    if (slug !== undefined) {
      return slug;
    }
  }
  const projectId = override ?? (yield* readProjectId);
  const api = yield* apiClient;
  const project = yield* api.projects.get({ params: { id: projectId } });
  return project.slug;
});

export const resolveTargetUrl = (resource: OpenResource) =>
  Effect.gen(function* () {
    const config = yield* ConfigStore;
    const webUrl = yield* config.getWebUrl;
    const page = RESOURCE_PAGES[resource];
    if (page.scope === "organization") {
      return `${webUrl}${page.path}`;
    }
    const projectUrl = linkedProjectSlug.pipe(
      Effect.map((slug) => `${webUrl}/projects/${encodeURIComponent(slug)}${page.path}`),
    );
    return page.scope === "project"
      ? yield* projectUrl
      : yield* projectUrl.pipe(
          Effect.catchTag("ProjectNotLinkedError", () => Effect.succeed(`${webUrl}${page.path}`)),
        );
  });

export const openCommand = Command.make(
  "open",
  {
    resource: Argument.Literals("resource", RESOURCES).pipe(
      Argument.withDescription(
        "Page to open: project (default), builds, updates, channels, branches, credentials, devices, env-vars, settings",
      ),
      optionalArgument,
    ),
  },
  Effect.fn(
    function* (args) {
      const runtime = yield* CliRuntime;
      const url = yield* resolveTargetUrl(args.resource ?? "project");
      yield* printHuman(`Opening ${url}`);
      const opened = yield* openUrl(url, runtime.platform);
      if (!opened) {
        yield* printHuman("Could not start a browser. Open the URL above manually.");
      }
      return { url, opened };
    },
    runCommand({ json: "value" }),
  ),
).pipe(
  Command.withDescription(
    "Open the dashboard URL (project or sub-resource) in the default browser",
  ),
);
