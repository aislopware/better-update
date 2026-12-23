import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { fromBase64 } from "@better-update/encoding";
import { toDbNull } from "@better-update/type-guards";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";

import { InvalidArgumentError } from "../../lib/exit-codes";
import { printHuman } from "../../lib/output";
import { optionalFlag } from "../../lib/params";
import { runCommand } from "../../lib/run-command";
import { apiClient } from "../../services/api-client";
import { resignInstructions } from "./resign-instructions";

import type { ApiClient } from "../../services/api-client";

const downloadProfileToTmp = (api: ApiClient, profileId: string) =>
  Effect.gen(function* () {
    const data = yield* api.appleProvisioningProfiles.download({ params: { id: profileId } });
    const target = path.join(tmpdir(), `better-update-resign-${data.id}.mobileprovision`);
    yield* Effect.promise(async () => writeFile(target, fromBase64(data.profileBase64)));
    return target;
  });

const fetchTeamIdentifier = (api: ApiClient, certId: string) =>
  api.appleDistributionCertificates
    .download({ params: { id: certId } })
    .pipe(Effect.map((cert) => cert.appleTeamIdentifier));

export const resignCommand = Command.make(
  "resign",
  {
    build: Flag.String("build").pipe(Flag.withDescription("Source build ID")),
    "profile-id": Flag.String("profile-id").pipe(
      Flag.withDescription(
        "Provisioning profile ID to bind to the resigned build (downloads it to a tmp path)",
      ),
      optionalFlag,
    ),
    "cert-id": Flag.String("cert-id").pipe(
      Flag.withDescription(
        "Distribution certificate ID; the instructions name its Apple team, to pick the Keychain identity",
      ),
      optionalFlag,
    ),
  },
  Effect.fn(
    function* (args) {
      const api = yield* apiClient;
      const build = yield* api.builds.get({ params: { id: args.build } });
      if (build.platform !== "ios") {
        return yield* new InvalidArgumentError({
          message: `Build ${args.build} is ${build.platform}. Re-signing currently covers iOS only.`,
        });
      }
      const link = yield* api.builds.getInstallLink({ params: { id: args.build } });

      const profileId = args["profile-id"];
      const certId = args["cert-id"];
      const [profilePath, appleTeamIdentifier] = yield* Effect.all(
        [
          profileId === undefined ? Effect.undefined : downloadProfileToTmp(api, profileId),
          certId === undefined ? Effect.undefined : fetchTeamIdentifier(api, certId),
        ],
        { concurrency: 2 },
      );

      yield* printHuman(
        resignInstructions({
          buildId: args.build,
          artifactUrl: link.artifactUrl,
          buildProfile: build.profile,
          profilePath,
          appleTeamIdentifier,
        }),
      );
      return {
        buildId: args.build,
        artifactUrl: link.artifactUrl,
        profilePath: toDbNull(profilePath),
        appleTeamIdentifier: toDbNull(appleTeamIdentifier),
      };
    },
    runCommand({ json: "value" }),
  ),
).pipe(
  Command.withDescription(
    "Print step-by-step instructions for re-signing an iOS build with a new provisioning profile",
  ),
);
