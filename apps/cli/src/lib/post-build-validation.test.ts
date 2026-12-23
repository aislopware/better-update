import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import { validateIosBuild } from "./post-build-validation";
import { quietServices, scopedTempDir } from "./test-fake-tools";

const TEAM = "ABCDE12345";

const plist = (body: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>${body}</dict></plist>`;

/** A bundle signed with the profile `profile-<bundleId>`, or with `profile`. */
const writeBundle = async (dir: string, bundleId: string, profile = `profile-${bundleId}`) => {
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "Info.plist"),
    plist(`<key>CFBundleIdentifier</key><string>${bundleId}</string>`),
  );
  await writeFile(
    path.join(dir, "embedded.mobileprovision"),
    plist(
      `<key>UUID</key><string>${profile}</string><key>TeamIdentifier</key><array><string>${TEAM}</string></array>`,
    ),
  );
};

/** Where Xcode puts each kind of target inside the app, by bundle id. */
const NESTED = {
  "com.example.app.widget": "PlugIns/Widget.appex",
  "com.example.app.intents": "Extensions/Intents.appex",
  "com.example.app.watch": "Watch/Watch.app",
  "com.example.app.watch.ext": "Watch/Watch.app/PlugIns/WatchExt.appex",
  "com.example.app.clip": "AppClips/Clip.app",
};

const makeArchive = Effect.gen(function* () {
  const archivePath = yield* scopedTempDir;
  const app = path.join(archivePath, "Products", "Applications", "App.app");
  yield* Effect.promise(async () => {
    await writeBundle(app, "com.example.app");
    await Promise.all(
      Object.entries(NESTED).map(async ([id, dir]) => writeBundle(path.join(app, dir), id)),
    );
  });
  const bundleIds = ["com.example.app", ...Object.keys(NESTED)];
  return {
    app,
    params: {
      archivePath,
      expectedTeamId: TEAM,
      expectedTargets: bundleIds.map((bundleId) => ({
        bundleId,
        profileUuid: `profile-${bundleId}`,
      })),
    },
  };
});

describe(validateIosBuild, () => {
  it.effect("finds extensions, watch apps and App Clips where Xcode embeds them", () =>
    Effect.gen(function* () {
      const { params } = yield* makeArchive;
      expect(yield* validateIosBuild(params)).toStrictEqual({ passed: true, warnings: [] });
    }).pipe(Effect.provide(quietServices)),
  );

  it.effect("checks the profile of a watch app's extension", () =>
    Effect.gen(function* () {
      const { app, params } = yield* makeArchive;
      const id = "com.example.app.watch.ext";
      yield* Effect.promise(async () => writeBundle(path.join(app, NESTED[id]), id, "other"));
      expect(yield* validateIosBuild(params)).toStrictEqual({
        passed: false,
        warnings: [`[${id}] Profile UUID mismatch: expected "profile-${id}", got "other"`],
      });
    }).pipe(Effect.provide(quietServices)),
  );
});
