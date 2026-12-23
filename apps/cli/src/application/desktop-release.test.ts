import { it } from "@effect/vitest";
import { Effect } from "effect";

import { makeOutputModeLayer } from "../lib/output-mode";
import { resolveReleaseBuilds } from "./desktop-release";

import type { ApiClient } from "../services/api-client";

const build = (
  id: string,
  format: string,
  architectures: readonly string[],
  appVersion = "1.2.0",
) => ({
  id,
  platform: "windows",
  distribution: "direct",
  appVersion,
  metadataJson: JSON.stringify({ windows: { architectures } }),
  artifact: { format },
});

const deb = (id: string, packageName: string) => ({
  ...build(id, "deb", ["x64"]),
  platform: "linux",
  metadataJson: JSON.stringify({ linux: { architectures: ["x64"], packageName } }),
});

/** Ids `release create` publishes, in order. `builds` is newest first, as the server lists them. */
const releaseOrder = (
  builds: readonly ReturnType<typeof build>[],
  released: readonly string[] = [],
  buildIds: readonly string[] = [],
  platform: "windows" | "linux" = "windows",
) =>
  resolveReleaseBuilds(
    {
      builds: {
        list: () => Effect.succeed({ items: builds }),
        get: ({ params }: { readonly params: { readonly id: string } }) =>
          Effect.succeed(builds.find((candidate) => candidate.id === params.id)),
      },
      desktopReleases: {
        list: () => Effect.succeed({ items: released.map((buildId) => ({ buildId })) }),
      },
    } as unknown as ApiClient,
    { projectId: "project", platform, buildIds, channel: "latest" },
  ).pipe(
    Effect.map((resolved) => resolved.map((candidate) => candidate.id)),
    Effect.provide(makeOutputModeLayer(true)),
  );

describe(resolveReleaseBuilds, () => {
  it.effect("releases every installer of the newest version, the newest build last", () =>
    Effect.gen(function* () {
      const ids = yield* releaseOrder([
        build("msi", "msi", ["x64"]),
        build("arm", "exe", ["arm64"]),
        build("x64", "exe", ["x64"]),
        build("older-version", "exe", ["x64"], "1.1.0"),
      ]);
      expect(ids).toStrictEqual(["x64", "arm", "msi"]);
    }),
  );

  it.effect("skips a build that was rebuilt for the same format and architecture", () =>
    Effect.gen(function* () {
      const ids = yield* releaseOrder([
        build("rebuilt", "exe", ["arm64", "x64"]),
        build("broken", "exe", ["x64", "arm64"]),
      ]);
      expect(ids).toStrictEqual(["rebuilt"]);
    }),
  );

  it.effect("releases every deb package of one version and architecture", () =>
    Effect.gen(function* () {
      const builds = [deb("cli", "example-cli"), deb("app", "example-app")];
      expect(yield* releaseOrder(builds, [], [], "linux")).toStrictEqual(["app", "cli"]);
      expect(yield* releaseOrder(builds, ["cli"], [], "linux")).toStrictEqual(["app"]);
    }),
  );

  it.effect("skips a deb that was rebuilt under the same package name", () =>
    Effect.gen(function* () {
      const builds = [
        deb("rebuilt", "example-app"),
        deb("cli", "example-cli"),
        deb("broken", "example-app"),
      ];
      expect(yield* releaseOrder(builds, [], [], "linux")).toStrictEqual(["cli", "rebuilt"]);
    }),
  );

  it.effect("does not fall back to the superseded build once the rebuild is released", () =>
    Effect.gen(function* () {
      const builds = [build("rebuilt", "exe", ["x64"]), build("broken", "exe", ["x64"])];
      const error = yield* Effect.flip(releaseOrder(builds, ["rebuilt"]));
      expect(error.message).toContain("already released");
      // Naming it is the way to go back to it on purpose.
      expect(yield* releaseOrder(builds, ["rebuilt"], ["broken"])).toStrictEqual(["broken"]);
    }),
  );

  it.effect("keeps the order of the ids given", () =>
    Effect.gen(function* () {
      const builds = [build("second", "exe", ["x64"]), build("first", "msi", ["x64"])];
      expect(yield* releaseOrder(builds, [], ["second", "first"])).toStrictEqual([
        "second",
        "first",
      ]);
    }),
  );
});
