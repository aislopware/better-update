import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Layer, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { CliRuntimeLive } from "../services/cli-runtime";
import { generateAndroidKeystore } from "./android-keystore";
import { buildUniversalApk } from "./bundletool";
import { runExpoExport } from "./expo-export";
import {
  extractMacosZip,
  extractTarGz,
  extractZip,
  bootSimulator,
  installAndLaunchAndroid,
  installAndLaunchIosDevice,
  installAndLaunchIosSimulator,
  openOnMac,
} from "./native-runner";
import { makeOutputModeLayer } from "./output-mode";

import type { CliRuntime } from "../services/cli-runtime";
import type { OutputMode } from "./output-mode";

interface Spawned {
  readonly args: readonly unknown[];
  readonly stdout: unknown;
  readonly stderr: unknown;
}

type Services =
  | ChildProcessSpawner.ChildProcessSpawner
  | CliRuntime
  | OutputMode
  | Layer.Success<typeof NodeServices.layer>;

/** Run `effect` with children that exit 0 at once, and return how each was spawned. */
const spawnedBy = <Value, Err>(effect: Effect.Effect<Value, Err, Services>, json: boolean) =>
  Effect.gen(function* () {
    const spawned: Spawned[] = [];
    const spawner = ChildProcessSpawner.ChildProcessSpawner.of({
      spawn: (command: ChildProcess.Command) =>
        Effect.sync(() => {
          if (ChildProcess.isStandardCommand(command)) {
            spawned.push({
              args: command.args,
              stdout: command.options.stdout,
              stderr: command.options.stderr,
            });
          }
          return {
            exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
            all: Stream.empty,
          };
        }),
    } as unknown as ChildProcessSpawner.ChildProcessSpawner["Service"]);
    // What follows the child (reading its output file) fails here; only the spawn matters.
    yield* effect.pipe(
      Effect.exit,
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provide(Layer.mergeAll(NodeServices.layer, CliRuntimeLive, makeOutputModeLayer(json))),
    );
    return spawned;
  });

const callers: readonly (readonly [string, Effect.Effect<unknown, unknown, Services>])[] = [
  [
    "expo export",
    runExpoExport({
      projectRoot: "/tmp",
      exportDir: "/tmp/export",
      platform: "ios",
      envVars: {},
      clear: false,
    }),
  ],
  [
    "keytool",
    generateAndroidKeystore({
      outputPath: "/tmp/release.keystore",
      keyAlias: "release-key",
      storePassword: "store-pass",
      keyPassword: "key-pass",
      commonName: "Example App",
      organization: "Example Corp",
    }),
  ],
  ["tar", extractTarGz("/tmp/app.tar.gz", "/tmp/out")],
  ["unzip", extractZip("/tmp/app.ipa", "/tmp/out")],
  ["ditto", extractMacosZip("/tmp/app.zip", "/tmp/out")],
  ["open", openOnMac("/tmp/Example.app")],
  [
    "adb",
    installAndLaunchAndroid({
      serial: "emulator-5554",
      apkPath: "/tmp/app.apk",
      packageName: "com.example.app",
    }),
  ],
  ["simctl boot", bootSimulator("SIM-1")],
  [
    "simctl",
    installAndLaunchIosSimulator({
      udid: "SIM-1",
      appDir: "/tmp/Example.app",
      bundleId: "com.example.app",
    }),
  ],
  [
    "devicectl",
    installAndLaunchIosDevice({
      udid: "DEV-1",
      ipaPath: "/tmp/app.ipa",
      bundleId: "com.example.app",
    }),
  ],
];

describe("tools whose output goes to the user", () => {
  it.effect.each(callers)("%s writes to stderr in --json mode, to stdout otherwise", ([, run]) =>
    Effect.gen(function* () {
      const machine = yield* spawnedBy(run, true);
      expect(machine.length).toBeGreaterThan(0);
      expect(machine.map(({ stdout }) => stdout)).toStrictEqual(machine.map(() => 2));
      const human = yield* spawnedBy(run, false);
      expect(human.map(({ stdout }) => stdout)).toStrictEqual(machine.map(() => "inherit"));
      expect([...machine, ...human].every(({ stderr }) => stderr === "inherit")).toBe(true);
    }),
  );

  it.effect("bundletool does too, and reads its passwords from private files", () =>
    Effect.gen(function* () {
      const workDir = yield* Effect.acquireRelease(
        Effect.promise(async () => mkdtemp(path.join(os.tmpdir(), "bu-bundletool-"))),
        (dir) => Effect.promise(async () => rm(dir, { recursive: true, force: true })),
      );
      const [spawned] = yield* spawnedBy(
        buildUniversalApk(
          { command: "bundletool", args: [] },
          {
            aabPath: "/tmp/app.aab",
            workDir,
            signing: {
              keystorePath: "/tmp/upload.jks",
              storePassword: "store-pass",
              keyAlias: "upload",
              keyPassword: "key-pass",
            },
          },
        ),
        true,
      );
      expect(spawned?.stdout).toBe(2);
      const passFile = path.join(workDir, "universal-apk", "ks-pass");
      expect(spawned?.args).toContain(`--ks-pass=file:${passFile}`);
      const password = yield* Effect.promise(async () => readFile(passFile, "utf8"));
      expect(password).toBe("store-pass");
    }),
  );
});
