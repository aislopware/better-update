import { compact } from "@better-update/type-guards";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import AppleUtils from "@expo/apple-utils";
import { Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";

import { makeInteractiveModeLayer } from "../../lib/interactive-mode";
import { makeOutputModeLayer } from "../../lib/output-mode";
import { ApiClientService } from "../../services/api-client";
import { AuthStore } from "../../services/auth-store";
import { CliRuntime } from "../../services/cli-runtime";
import { ConfigStore } from "../../services/config-store";
import { devicesCommand } from "./index";
import { syncTeamDevices } from "./sync";

import type { ApiClient } from "../../services/api-client";

const IPHONE = "00008030-001c45663c90802e";
const MAC = "abcdef01-2345-6789-abcd-ef0123456789";
const TEAM = "team-1";

interface Call {
  readonly name: string;
  readonly input: unknown;
}

const localDevice = (overrides: object) => ({
  id: "dev-1",
  appleTeamId: TEAM,
  identifier: IPHONE,
  name: "Phone",
  deviceClass: "IPHONE",
  enabled: true,
  appleDevicePortalId: null,
  ...overrides,
});

const makeApi = (items: readonly object[] = []) => {
  const calls: Call[] = [];
  const record = (name: string, answer: object) => (input: unknown) =>
    Effect.sync(() => {
      calls.push({ name, input });
      return answer;
    });
  const api = {
    devices: {
      register: record("register", localDevice({})),
      createRegistrationRequest: record("invite", {
        id: "request-1",
        url: "https://api.example.com/register-device/request-1",
        expiresAt: "2026-01-02T00:00:00Z",
      }),
      list: record("list", { items, page: 1, limit: 100, total: items.length }),
      syncDevices: record("sync", { created: 0, linked: 0, unchanged: 0 }),
    },
  } as unknown as ApiClient;
  return { api, calls };
};

const runDevices = Command.runWith(devicesCommand, { version: "0.0.0" });

const run = (args: readonly string[]) =>
  Effect.gen(function* () {
    const { api, calls } = makeApi();
    const exitCodes: number[] = [];
    const services = Layer.mergeAll(
      NodeServices.layer,
      FetchHttpClient.layer,
      makeInteractiveModeLayer(false),
      makeOutputModeLayer(false),
      Layer.succeed(CliRuntime, {
        argv: [],
        platform: "linux",
        cwd: Effect.succeed("/"),
        getEnv: () => Effect.sync((): string | undefined => undefined),
        homeDirectory: Effect.succeed("/"),
        userName: Effect.succeed("test"),
        commandEnvironment: () => Effect.succeed({}),
        setExitCode: (code) => Effect.sync(() => exitCodes.push(code)),
      }),
      Layer.succeed(ApiClientService, {
        get: Effect.succeed(api),
      } as unknown as typeof ApiClientService.Service),
      Layer.succeed(AuthStore, {} as unknown as typeof AuthStore.Service),
      Layer.succeed(ConfigStore, {} as unknown as typeof ConfigStore.Service),
    );
    const outcome = yield* (
      runDevices(args) as Effect.Effect<void, unknown, Layer.Success<typeof services>>
    ).pipe(Effect.provide(services), Effect.result);
    return { calls, failed: outcome._tag === "Failure" || exitCodes.length > 0 };
  });

describe("devices add", () => {
  it.effect.each([
    ["24h", 24],
    ["7d", 168],
    ["48", 48],
  ] as const)("--expires-in %s asks for %d hours", ([value, ttlHours]) =>
    Effect.gen(function* () {
      const { calls } = yield* run(["add", "--invite", "--no-qr", "--expires-in", value]);
      expect(calls).toMatchObject([{ name: "invite", input: { payload: { ttlHours } } }]);
    }),
  );

  it.effect.each(["1w", "90m", "7D", "0h", "8d"])("refuses --expires-in %s", (value) =>
    Effect.gen(function* () {
      const { calls, failed } = yield* run(["add", "--invite", "--expires-in", value]);
      expect(failed).toBe(true);
      expect(calls).toStrictEqual([]);
    }),
  );

  it.effect("sends the class it is given and refuses one it does not know", () =>
    Effect.gen(function* () {
      const known = yield* run(["add", "--udid", MAC, "--device-class", "MAC"]);
      expect(known.calls).toMatchObject([{ input: { payload: { deviceClass: "MAC" } } }]);

      const unknown = yield* run(["add", "--udid", MAC, "--device-class", "mac"]);
      expect(unknown.failed).toBe(true);
      expect(unknown.calls).toStrictEqual([]);
    }),
  );
});

describe("the device class of devices add", () => {
  it.effect.each([
    [["--udid", MAC], "MAC"],
    [["--udid", ` ${MAC.toUpperCase()} `], "MAC"],
    [["--udid", MAC, "--device-class", "UNKNOWN"], "UNKNOWN"],
    [["--udid", IPHONE], "IPHONE"],
    [["--udid", "a".repeat(40)], "IPHONE"],
  ] as const)("%j registers %s", ([args, deviceClass]) =>
    Effect.gen(function* () {
      const { calls } = yield* run(["add", ...args]);
      expect(calls).toMatchObject([{ name: "register", input: { payload: { deviceClass } } }]);
    }),
  );

  it.effect("is a hint of IPHONE on an invitation that names none", () =>
    Effect.gen(function* () {
      const { calls } = yield* run(["add", "--invite", "--no-qr"]);
      expect(calls).toMatchObject([
        { name: "invite", input: { payload: { deviceClassHint: "IPHONE" } } },
      ]);
    }),
  );
});

describe("devices list", () => {
  it.effect.each([
    [["--enabled"], "true"],
    [["--no-enabled"], "false"],
    [[], undefined],
  ] as const)("%j leaves the filtering to the server", ([args, enabled]) =>
    Effect.gen(function* () {
      const { calls } = yield* run(["list", ...args]);
      expect(calls).toStrictEqual([
        { name: "list", input: { query: { page: 1, limit: 20, ...compact({ enabled }) } } },
      ]);
    }),
  );
});

describe(syncTeamDevices, () => {
  const appleDevice = (id: string, udid: string, status: string, deviceClass = "IPHONE") =>
    ({
      id,
      attributes: { udid, name: "Phone", deviceClass, status },
    }) as unknown as AppleUtils.Device;

  const sync = (
    local: readonly object[],
    onApple: readonly AppleUtils.Device[],
    options: { readonly push: boolean; readonly pull: boolean },
  ) =>
    Effect.gen(function* () {
      const { api, calls } = makeApi(local);
      vi.spyOn(AppleUtils.Device, "getAsync").mockResolvedValue([...onApple]);
      const create = vi
        .spyOn(AppleUtils.Device, "createAsync")
        .mockImplementation(async (_, device) => appleDevice("new", device.udid, "ENABLED"));
      yield* syncTeamDevices(api, {}, { appleTeamId: TEAM, ...options }).pipe(
        Effect.provide(makeOutputModeLayer(true)),
      );
      const synced = calls.find((call) => call.name === "sync")?.input as
        | { payload: { devices: { appleDevicePortalId: string }[] } }
        | undefined;
      return {
        registered: create.mock.calls.map(([, device]) => device),
        reconciled: synced?.payload.devices.map((device) => device.appleDevicePortalId) ?? [],
      };
    });

  it.effect("registers enabled devices only, a Mac as a Mac", () =>
    Effect.gen(function* () {
      const { registered } = yield* sync(
        [
          localDevice({}),
          localDevice({ identifier: MAC, name: "Mac", deviceClass: "MAC" }),
          localDevice({ identifier: "a".repeat(40), enabled: false }),
        ],
        [],
        { push: true, pull: true },
      );
      expect(registered).toStrictEqual([
        { name: "Phone", udid: IPHONE, platform: "IOS" },
        { name: "Mac", udid: MAC, platform: "MAC_OS" },
      ]);
    }),
  );

  it.effect("still links a disabled device that Apple already has", () =>
    Effect.gen(function* () {
      const { reconciled } = yield* sync(
        [localDevice({ enabled: false })],
        [appleDevice("known", IPHONE.toUpperCase(), "ENABLED")],
        { push: true, pull: false },
      );
      expect(reconciled).toStrictEqual(["known"]);
    }),
  );

  it.effect("neither imports nor registers again what is disabled on Apple", () =>
    Effect.gen(function* () {
      const { registered, reconciled } = yield* sync(
        [localDevice({})],
        [
          appleDevice("off", IPHONE, "DISABLED"),
          appleDevice("off-twin", MAC, "DISABLED"),
          appleDevice("on-twin", MAC, "ENABLED"),
        ],
        { push: true, pull: true },
      );
      expect(registered).toStrictEqual([]);
      expect(reconciled).toStrictEqual(["on-twin"]);
    }),
  );
});
