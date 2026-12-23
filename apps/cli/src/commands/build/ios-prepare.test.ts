import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { it as effectIt } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { quietServices, scopedTempDir } from "../../lib/test-fake-tools";
import { findSimulatorApp, podInstallSteps } from "./ios-prepare";

const env = { LANG: "en_US.UTF-8" };

describe(podInstallSteps, () => {
  it("runs pod install through bundler when the project has a Gemfile", () => {
    const steps = podInstallSteps({
      projectRoot: "/app",
      podsDir: "/app/ios",
      hasGemfile: true,
      env,
    });
    expect(steps).toStrictEqual([
      {
        name: "bundle install",
        command: { command: "bundle", args: ["install"], cwd: "/app", env },
      },
      {
        name: "pod install",
        command: { command: "bundle", args: ["exec", "pod", "install"], cwd: "/app/ios", env },
      },
    ]);
  });

  it("runs plain pod install when there is no Gemfile", () => {
    const steps = podInstallSteps({
      projectRoot: "/app",
      podsDir: "/app/ios",
      hasGemfile: false,
      env,
    });
    expect(steps).toStrictEqual([
      { name: "pod install", command: { command: "pod", args: ["install"], cwd: "/app/ios", env } },
    ]);
  });
});

describe(findSimulatorApp, () => {
  /** Built products by directory name, each with a bundle id. */
  const findIn = (apps: Readonly<Record<string, string>>, bundleId: string) =>
    Effect.gen(function* () {
      const products = yield* scopedTempDir;
      yield* Effect.promise(async () =>
        Promise.all(
          Object.entries(apps).map(async ([name, id]) => {
            await mkdir(path.join(products, name));
            await writeFile(
              path.join(products, name, "Info.plist"),
              `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>`,
            );
          }),
        ),
      );
      return path.basename(yield* findSimulatorApp(products, bundleId));
    }).pipe(Effect.scoped, Effect.provide(quietServices));

  const apps = { "AClip.app": "com.example.app.Clip", "Main.app": "com.example.app" };

  effectIt.effect("picks the app over a clip that sorts first", () =>
    Effect.gen(function* () {
      expect(yield* findIn(apps, "com.example.app")).toBe("Main.app");
    }),
  );

  effectIt.effect("picks the containing app when the built bundle id is not the expected one", () =>
    Effect.gen(function* () {
      expect(yield* findIn(apps, "com.example.other")).toBe("Main.app");
    }),
  );

  effectIt.effect("takes the only app whatever its bundle id", () =>
    Effect.gen(function* () {
      expect(yield* findIn({ "Only.app": "com.example.only" }, "com.example.app")).toBe("Only.app");
    }),
  );
});
