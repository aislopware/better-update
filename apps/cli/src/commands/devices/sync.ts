import AppleUtils from "@expo/apple-utils";
import { Effect, Result } from "effect";
import { Command, Flag } from "effect/cli";

import { createAscKeyViaLogin } from "../../application/asc-key-resolve";
import { buildTokenRequestContext, wrapConnect } from "../../lib/apple-asc-connect";
import {
  isDisabledOnApple,
  reconcilePortalSnapshot,
  registerAppleDevice,
  toAppleDevice,
} from "../../lib/apple-device-roster";
import { fetchAscCredentials } from "../../lib/asc-credentials";
import { InvalidArgumentError } from "../../lib/exit-codes";
import { printHuman, printHumanKeyValue } from "../../lib/output";
import { optionalFlag } from "../../lib/params";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";

import type { AppleDevice, LocalDeviceClass } from "../../lib/apple-device-roster";
import type { ApiClient } from "../../services/api-client";

const LIST_LIMIT = 100;

interface LocalDevice {
  readonly identifier: string;
  readonly name: string;
  readonly deviceClass: LocalDeviceClass;
  readonly enabled: boolean;
}

interface SyncTarget {
  readonly ascApiKeyId: string;
  readonly appleTeamId: string;
}

interface SyncArgs {
  readonly "apple-team-id"?: string | undefined;
  readonly "asc-api-key-id"?: string | undefined;
}

/**
 * Resolve which ASC key authenticates the sync and which internal team it
 * targets. Result flag suffices: an ASC key already carries its team, and a team
 * resolves to the ASC key uploaded for it.
 */
const resolveTarget = (api: ApiClient, args: SyncArgs) =>
  Effect.gen(function* () {
    const keyArg = args["asc-api-key-id"];
    const teamArg = args["apple-team-id"];
    const ascKeys = yield* api.ascApiKeys.list();

    if (keyArg !== undefined) {
      const match = ascKeys.items.find((key) => key.id === keyArg);
      if (match === undefined) {
        return yield* new InvalidArgumentError({
          message: `ASC API key "${keyArg}" not found in this organization.`,
        });
      }
      const appleTeamId = teamArg ?? match.appleTeamId;
      if (!appleTeamId) {
        return yield* new InvalidArgumentError({
          message: `ASC API key "${keyArg}" is not linked to an Apple team; pass --apple-team-id <uuid>.`,
        });
      }
      return { ascApiKeyId: keyArg, appleTeamId } satisfies SyncTarget;
    }

    if (teamArg !== undefined) {
      const match = ascKeys.items.find((key) => key.appleTeamId === teamArg);
      if (match !== undefined) {
        return { ascApiKeyId: match.id, appleTeamId: teamArg } satisfies SyncTarget;
      }
      // A fresh team has no key yet — offer to mint one from an Apple ID login
      // (the login picks the team, so verify the key landed on the target team).
      const created = yield* createAscKeyViaLogin(
        api,
        `No ASC API key stored for team "${teamArg}". Create one now from your Apple ID?`,
      ).pipe(Effect.orElseSucceed(() => null));
      if (created !== null) {
        const refreshed = yield* api.ascApiKeys.list();
        const onTeam = refreshed.items.some(
          (key) => key.id === created.id && key.appleTeamId === teamArg,
        );
        if (onTeam) {
          return { ascApiKeyId: created.id, appleTeamId: teamArg } satisfies SyncTarget;
        }
        yield* printHuman(
          `The created key ${created.keyId} belongs to a different Apple team than "${teamArg}".`,
        );
      }
      return yield* new InvalidArgumentError({
        message: `No ASC API key found for team "${teamArg}". Create one with \`better-update credentials generate asc-key\`, or import a .p8 with \`better-update credentials upload-asc-key\`.`,
      });
    }

    return yield* new InvalidArgumentError({
      message: "Pass --apple-team-id <uuid> or --asc-api-key-id <id> to choose what to sync.",
    });
  });

const listAllLocalDevices = (api: ApiClient, appleTeamId: string) =>
  Effect.gen(function* () {
    const items: LocalDevice[] = [];
    let page = 1;
    let fetched = 0;
    let total = Number.POSITIVE_INFINITY;
    // List across teams (no `appleTeamId` filter) so team-less devices are seen:
    // sync claims unassigned devices for the target team. Devices already on
    // another team are skipped — they are not this sync's to push or link.
    while (fetched < total) {
      const result = yield* api.devices.list({
        query: { page, limit: LIST_LIMIT },
      });
      ({ total } = result);
      if (result.items.length === 0) {
        break;
      }
      fetched += result.items.length;
      for (const device of result.items) {
        if (device.appleTeamId === appleTeamId || device.appleTeamId === null) {
          items.push({
            identifier: device.identifier,
            name: device.name,
            deviceClass: device.deviceClass,
            enabled: device.enabled,
          });
        }
      }
      page += 1;
    }
    return items;
  });

/**
 * Register devices on Apple. Each create is isolated so one rejection (e.g. a
 * stale/invalid UDID) does not abort the rest of the sync.
 */
const pushDevices = (ctx: AppleUtils.RequestContext, devices: readonly LocalDevice[]) =>
  Effect.gen(function* () {
    const pushed: AppleDevice[] = [];
    const pushFailures: { readonly identifier: string; readonly message: string }[] = [];
    for (const device of devices) {
      const result = yield* Effect.result(registerAppleDevice(ctx, device));
      if (Result.isSuccess(result)) {
        pushed.push(result.success);
      } else {
        pushFailures.push({ identifier: device.identifier, message: result.failure.message });
      }
    }
    return { pushed, pushFailures };
  });

/** Enabled local devices that Apple knows only through disabled records. */
const blockedByApple = (local: readonly LocalDevice[], appleDevices: readonly AppleDevice[]) => {
  const byUdid = Map.groupBy(appleDevices, (device) => device.udid.toLowerCase());
  return local.flatMap(({ enabled, identifier }) =>
    enabled && byUdid.get(identifier.toLowerCase())?.every(isDisabledOnApple) === true
      ? [identifier]
      : [],
  );
};

/** Reconcile one team's devices with Apple in both directions, as far as asked. */
export const syncTeamDevices = (
  api: ApiClient,
  ctx: AppleUtils.RequestContext,
  params: { readonly appleTeamId: string; readonly push: boolean; readonly pull: boolean },
) =>
  Effect.gen(function* () {
    const appleDevices = (yield* wrapConnect("apple-list-devices", async () =>
      AppleUtils.Device.getAsync(ctx),
    )).map(toAppleDevice);
    const local = yield* listAllLocalDevices(api, params.appleTeamId);
    const localUdids = new Set(local.map((device) => device.identifier.toLowerCase()));

    const appleUdids = new Set(appleDevices.map((device) => device.udid.toLowerCase()));
    const missingOnApple = local.filter(
      (device) => !appleUdids.has(device.identifier.toLowerCase()),
    );
    // A disabled device stays local: a registration uses up one of the team's
    // yearly slots on Apple.
    const { pushed, pushFailures } = yield* pushDevices(
      ctx,
      params.push ? missingOnApple.filter((device) => device.enabled) : [],
    );

    // Reconcile the Apple snapshot into our DB. When --no-pull, restrict to
    // UDIDs we already track so existing devices still get their portal id
    // linked, but Apple-only devices are not imported.
    const summary = yield* reconcilePortalSnapshot(
      api,
      params.appleTeamId,
      [...appleDevices, ...pushed].filter(
        (device) => params.pull || localUdids.has(device.udid.toLowerCase()),
      ),
    );

    yield* printHumanKeyValue([
      ["Apple devices", String(appleDevices.length + pushed.length)],
      ["Pushed to Apple", String(pushed.length)],
      ["Imported locally", String(summary.created)],
      ["Linked (portal id set)", String(summary.linked)],
      ["Already synced", String(summary.unchanged)],
    ]);
    const skipped = missingOnApple.filter((device) => !device.enabled).length;
    if (params.push && skipped > 0) {
      yield* printHuman(`Not pushed because disabled in better-update: ${String(skipped)}`);
    }
    for (const identifier of blockedByApple(local, appleDevices)) {
      yield* printHuman(
        `⚠ ${identifier} is disabled on the Apple portal, so profiles leave it out until it is enabled there.`,
      );
    }
    for (const failure of pushFailures) {
      yield* printHuman(`⚠ Could not push ${failure.identifier} to Apple: ${failure.message}`);
    }

    return {
      appleTeamId: params.appleTeamId,
      pushed: pushed.length,
      ...summary,
      pushFailures,
    };
  });

export const syncDeviceCommand = Command.make(
  "sync",
  {
    "apple-team-id": Flag.String("apple-team-id").pipe(
      Flag.withDescription(
        "Internal team Id (UUID) to sync; derived from --asc-api-key-id if omitted",
      ),
      optionalFlag,
    ),
    "asc-api-key-id": Flag.String("asc-api-key-id").pipe(
      Flag.withDescription(
        "ASC API key to authenticate with; derived from --apple-team-id if omitted",
      ),
      optionalFlag,
    ),
    push: Flag.Boolean("push").pipe(
      Flag.withDescription(
        "Register enabled local-only devices on Apple (--no-push: Skip registering local devices on Apple (--no-push))",
      ),
      Flag.withDefault(true),
    ),
    pull: Flag.Boolean("pull").pipe(
      Flag.withDescription(
        "Import Apple-registered devices into better-update (--no-pull: Skip importing Apple devices (--no-pull))",
      ),
      Flag.withDefault(true),
    ),
  },
  Effect.fn(
    function* (args) {
      const api = yield* apiClient;
      const target = yield* resolveTarget(api, args);

      const creds = yield* fetchAscCredentials(api, target.ascApiKeyId);
      return yield* syncTeamDevices(api, buildTokenRequestContext(creds), {
        appleTeamId: target.appleTeamId,
        push: args.push,
        pull: args.pull,
      });
    },
    runCommand({ json: "value" }),
  ),
).pipe(
  Command.withDescription(
    "Sync devices with Apple App Store Connect: register local-only devices on Apple and import devices already registered there",
  ),
);
