import { it } from "@effect/vitest";
import AppleUtils from "@expo/apple-utils";
import { Effect } from "effect";

import { collectProfileDeviceSet } from "./apple-device-roster";

import type { ApiClient } from "../services/api-client";

const DISABLED_UDID = "00008030-001c45663c90802e";
const TWIN_UDID = "00008030-001122334455667a";
const NEW_MAC_UDID = "abcdef01-2345-6789-abcd-ef0123456789";

const portalRecord = (id: string, udid: string, status: string) =>
  ({
    id,
    attributes: { udid, name: "Phone", deviceClass: "IPHONE", status },
  }) as unknown as AppleUtils.Device;

describe(collectProfileDeviceSet, () => {
  it.effect("attaches usable records only and does not register a disabled device again", () =>
    Effect.gen(function* () {
      const items = [
        { id: "d1", identifier: DISABLED_UDID, name: "Off", deviceClass: "IPHONE", enabled: true },
        { id: "d2", identifier: TWIN_UDID, name: "Twin", deviceClass: "IPHONE", enabled: true },
        { id: "d3", identifier: NEW_MAC_UDID, name: "Mac", deviceClass: "MAC", enabled: true },
      ];
      const api = {
        devices: {
          list: () => Effect.succeed({ items, total: items.length }),
          syncDevices: () => Effect.succeed({ created: 0, linked: 0, unchanged: 0 }),
        },
      } as unknown as ApiClient;
      vi.spyOn(AppleUtils.Device, "getAsync").mockResolvedValue([
        portalRecord("off", DISABLED_UDID, "DISABLED"),
        portalRecord("twin-off", TWIN_UDID, "DISABLED"),
        portalRecord("twin-on", TWIN_UDID, "ENABLED"),
      ]);
      const create = vi
        .spyOn(AppleUtils.Device, "createAsync")
        .mockResolvedValue(portalRecord("mac", NEW_MAC_UDID, "ENABLED"));

      const set = yield* collectProfileDeviceSet(
        api,
        {},
        { appleTeamId: "team-1", deviceIds: undefined },
      );

      expect(set).toStrictEqual({
        attachIds: ["twin-on", "mac"],
        rosterUdids: [DISABLED_UDID, TWIN_UDID, NEW_MAC_UDID],
        unprovisionable: [DISABLED_UDID],
      });
      expect(create.mock.calls.map(([, device]) => device)).toStrictEqual([
        { name: "Mac", udid: NEW_MAC_UDID, platform: "MAC_OS" },
      ]);
    }),
  );
});
