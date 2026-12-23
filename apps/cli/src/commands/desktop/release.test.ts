import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";

import { makeOutputModeLayer } from "../../lib/output-mode";
import { quietServices } from "../../lib/test-fake-tools";
import { ApiClientService } from "../../services/api-client";
import { AuthStore } from "../../services/auth-store";
import { ConfigStore } from "../../services/config-store";
import { desktopReleaseCommand } from "./release";

const RELEASE = {
  id: "release-1",
  appVersion: "2.0.0",
  critical: true,
  halted: false,
  rolloutPercentage: 100,
  phasedRolloutHours: null,
};

describe("release critical", () => {
  /** What the command prints when the server answers with this release. */
  const critical = (release: Partial<typeof RELEASE>) =>
    Effect.gen(function* () {
      const services = Layer.mergeAll(
        quietServices,
        makeOutputModeLayer(false),
        FetchHttpClient.layer,
        Layer.succeed(ApiClientService, {
          get: Effect.succeed({
            desktopReleases: { update: () => Effect.succeed({ ...RELEASE, ...release }) },
          }),
        } as unknown as typeof ApiClientService.Service),
        Layer.succeed(AuthStore, {} as unknown as typeof AuthStore.Service),
        Layer.succeed(ConfigStore, {} as unknown as typeof ConfigStore.Service),
      );
      const lines: string[] = [];
      const log = vi.spyOn(console, "log").mockImplementation((line: string) => {
        lines.push(line);
      });
      const run = Command.runWith(desktopReleaseCommand("macos"), { version: "0.0.0" });
      yield* (
        run(["critical", "release-1"]) as Effect.Effect<void, never, Layer.Success<typeof services>>
      ).pipe(
        Effect.provide(services),
        Effect.ensuring(
          Effect.sync(() => {
            log.mockRestore();
          }),
        ),
      );
      return lines.join("\n");
    });

  it.live("says when electron-updater feeds do not require the version yet", () =>
    Effect.gen(function* () {
      const partial = yield* critical({ rolloutPercentage: 10 });
      expect(partial).toContain("installs older than 2.0.0 are asked to update");
      expect(partial).toContain(
        "It is 10% now: electron-updater feeds name its version as minimumSupportedVersion only once it is fully rolled out.",
      );
      expect(yield* critical({ halted: true })).toContain("It is halted now");
    }),
  );

  it.live("adds nothing for a full rollout or a release that is not critical", () =>
    Effect.gen(function* () {
      expect(yield* critical({})).not.toContain("minimumSupportedVersion");
      expect(yield* critical({ critical: false, rolloutPercentage: 10 })).toBe(
        "Release release-1 is no longer critical.",
      );
    }),
  );
});
