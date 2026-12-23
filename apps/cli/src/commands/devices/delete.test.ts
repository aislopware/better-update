import { it } from "@effect/vitest";
import { Effect } from "effect";

import { runStubbedCommand } from "../../lib/test-command";
import { deleteDeviceCommand } from "./delete";

import type { ApiClient } from "../../services/api-client";

describe("devices delete", () => {
  it.effect("--json prints one document with the deleted id", () =>
    Effect.gen(function* () {
      const api = { devices: { delete: () => Effect.succeed({}) } } as unknown as ApiClient;
      const { exitCode, stdout } = yield* runStubbedCommand(
        deleteDeviceCommand,
        ["device-1", "--yes"],
        { api, json: true },
      );
      expect(exitCode).toBe(0);
      expect(JSON.parse(stdout)).toMatchObject({
        ok: true,
        data: { id: "device-1", deleted: true },
      });
    }),
  );
});
