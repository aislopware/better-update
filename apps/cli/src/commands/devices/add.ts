import { DeviceClass } from "@better-update/api";
import { compact } from "@better-update/type-guards";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import qrcode from "qrcode-terminal";

import { InvalidArgumentError } from "../../lib/exit-codes";
import { printHuman, printHumanKeyValue } from "../../lib/output";
import { optionalFlag } from "../../lib/params";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";

import type { ApiClient } from "../../services/api-client";

const MAX_TTL_HOURS = 168;

/** `24h`, `7d` or a bare number of hours. */
const parseTtlHours = (value: string) => {
  const match = /^(?<amount>[0-9]+)(?<unit>[hd])?$/u.exec(value);
  const hours = Number(match?.[1]) * (match?.[2] === "d" ? 24 : 1);
  return hours >= 1 && hours <= MAX_TTL_HOURS
    ? Effect.succeed(hours)
    : Effect.fail(
        new InvalidArgumentError({
          message: `--expires-in must look like 24h or 7d (1h to ${String(MAX_TTL_HOURS)}h), got "${value}"`,
        }),
      );
};

/** Only a Mac has an identifier of this form; an iPhone and an iPad share theirs. */
const MAC_IDENTIFIER = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;

const inferDeviceClass = (identifier: string): typeof DeviceClass.Type =>
  MAC_IDENTIFIER.test(identifier.trim()) ? "MAC" : "IPHONE";

const renderQrcode = (url: string): Effect.Effect<string> =>
  Effect.callback<string>((resume) => {
    qrcode.generate(url, { small: true }, (qr) => {
      resume(Effect.succeed(qr));
    });
  });

interface InviteArgs {
  readonly name?: string;
  readonly deviceClass: typeof DeviceClass.Type;
  readonly appleTeamId?: string;
  readonly ttl: number;
  readonly renderQr: boolean;
}

const handleInvite = (api: ApiClient, args: InviteArgs) =>
  Effect.gen(function* () {
    const result = yield* api.devices.createRegistrationRequest({
      payload: compact({
        deviceNameHint: args.name,
        deviceClassHint: args.deviceClass,
        appleTeamId: args.appleTeamId,
        ttlHours: args.ttl,
      }),
    });
    yield* printHuman("Share this URL with the device owner (open it in Safari on iOS):");
    yield* printHumanKeyValue([
      ["URL", result.url],
      ["Expires at", result.expiresAt],
      ["Request ID", result.id],
    ]);
    if (args.renderQr) {
      const rendered = yield* renderQrcode(result.url);
      yield* printHuman("");
      yield* printHuman(rendered);
    }
    return result;
  });

export const addDeviceCommand = Command.make(
  "add",
  {
    udid: Flag.String("udid").pipe(
      Flag.withDescription("Apple UDID (40 hex, or UUID format)"),
      optionalFlag,
    ),
    name: Flag.String("name").pipe(
      Flag.withDescription("Friendly name for the device"),
      optionalFlag,
    ),
    "device-class": Flag.Literals("device-class", DeviceClass.literals).pipe(
      Flag.withDescription(
        "Device class (default: MAC for a --udid in UUID format, else IPHONE; pass IPAD for an iPad)",
      ),
      optionalFlag,
    ),
    "apple-team-id": Flag.String("apple-team-id").pipe(
      Flag.withDescription(
        "Internal team Id (UUID from `credentials list`), not the Apple Team Identifier (e.g. 233P57T2L4)",
      ),
      optionalFlag,
    ),
    invite: Flag.Boolean("invite").pipe(
      Flag.withDescription(
        "Generate a self-service registration URL the user opens on their iOS device in Safari",
      ),
      Flag.withDefault(false),
    ),
    "expires-in": Flag.String("expires-in").pipe(
      Flag.withDescription("Invitation TTL (e.g. 24h, 7d, max 168h)"),
      Flag.withDefault("24h"),
    ),
    qr: Flag.Boolean("qr").pipe(
      Flag.withDescription(
        "Render a scannable QR code alongside the invitation URL (--no-qr: Skip QR rendering (use --no-qr))",
      ),
      Flag.withDefault(true),
    ),
  },
  Effect.fn(
    function* (args) {
      const api = yield* apiClient;

      if (args.invite) {
        const ttl = yield* parseTtlHours(args["expires-in"]);
        return yield* handleInvite(api, {
          renderQr: args.qr,
          deviceClass: args["device-class"] ?? "IPHONE",
          ttl,
          ...compact({ name: args.name, appleTeamId: args["apple-team-id"] }),
        });
      }

      if (args.udid === undefined) {
        return yield* new InvalidArgumentError({
          message:
            "Pass --udid <udid> --name <name>, or use --invite to generate an enrollment URL.",
        });
      }
      const name = args.name ?? args.udid;
      const device = yield* api.devices.register({
        payload: {
          identifier: args.udid,
          name,
          deviceClass: args["device-class"] ?? inferDeviceClass(args.udid),
          ...compact({ appleTeamId: args["apple-team-id"] }),
        },
      });
      yield* printHumanKeyValue([
        ["ID", device.id],
        ["Name", device.name],
        ["UDID", device.identifier],
        ["Class", device.deviceClass],
        ["Enabled", device.enabled ? "yes" : "no"],
      ]);
      return device;
    },
    runCommand({ json: "value" }),
  ),
).pipe(
  Command.withDescription(
    "Register an Apple device (direct via --udid, or generate an invitation URL via --invite)",
  ),
);
