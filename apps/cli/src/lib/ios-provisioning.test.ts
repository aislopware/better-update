import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect, Exit, Scope } from "effect";

import { MissingCredentialsError, ProvisioningError } from "./exit-codes";
import {
  extractProvisioningInfo,
  installProvisioningProfile,
  requireProfileCertificate,
} from "./ios-provisioning";
import { quietServices } from "./test-fake-tools";
import { failureError } from "./test-utils";

// The real ones are the account's own, which a test must not touch.
const dirs = vi.hoisted(() => ({ mobileDevice: "", userData: "" }));
vi.mock(import("./xcode-profile-dirs"), () => ({ xcodeProfileDirectories: () => dirs }));

beforeEach(async () => {
  dirs.mobileDevice = await mkdtemp(path.join(tmpdir(), "better-update-profiles-"));
});

afterEach(async () => {
  await rm(dirs.mobileDevice, { recursive: true, force: true });
});

// ── fixtures ──────────────────────────────────────────────────────

const VALID_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>AppIDName</key>
\t<string>My App</string>
\t<key>ApplicationIdentifierPrefix</key>
\t<array>
\t\t<string>ABCD1234EF</string>
\t</array>
\t<key>CreationDate</key>
\t<date>2026-01-15T12:00:00Z</date>
\t<key>Platform</key>
\t<array>
\t\t<string>iOS</string>
\t</array>
\t<key>DeveloperCertificates</key>
\t<array>
\t\t<data>SOMEBASE64DATA==</data>
\t</array>
\t<key>Entitlements</key>
\t<dict>
\t\t<key>application-identifier</key>
\t\t<string>ABCD1234EF.com.example.app</string>
\t\t<key>get-task-allow</key>
\t\t<false/>
\t</dict>
\t<key>Name</key>
\t<string>MyApp AppStore</string>
\t<key>ProvisionedDevices</key>
\t<array>
\t\t<string>00008030-000000000000000E</string>
\t</array>
\t<key>TeamIdentifier</key>
\t<array>
\t\t<string>ABCD1234EF</string>
\t\t<string>XYZ0000000</string>
\t</array>
\t<key>TeamName</key>
\t<string>Example Inc.</string>
\t<key>TimeToLive</key>
\t<integer>365</integer>
\t<key>UUID</key>
\t<string>11111111-2222-3333-4444-555555555555</string>
\t<key>Version</key>
\t<integer>1</integer>
</dict>
</plist>`;

// ── tests ─────────────────────────────────────────────────────────

describe(extractProvisioningInfo, () => {
  it.effect("parses UUID, Name, and first TeamIdentifier from a realistic plist", () =>
    Effect.gen(function* () {
      const info = yield* extractProvisioningInfo(VALID_PLIST);
      expect(info.uuid).toBe("11111111-2222-3333-4444-555555555555");
      expect(info.name).toBe("MyApp AppStore");
      expect(info.teamId).toBe("ABCD1234EF");
    }),
  );

  it.effect("fails with ProvisioningError when UUID is missing", () =>
    Effect.gen(function* () {
      const withoutUuid = VALID_PLIST.replace(/<key>UUID<\/key>\s*<string>[^<]+<\/string>/, "");
      const exit = yield* extractProvisioningInfo(withoutUuid).pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = failureError(exit);
        expect(error).toBeInstanceOf(ProvisioningError);
        expect(error!.message).toContain("UUID");
      }
    }),
  );

  it.effect("fails when TeamIdentifier array is missing", () =>
    Effect.gen(function* () {
      const withoutTeam = VALID_PLIST.replace(
        /<key>TeamIdentifier<\/key>\s*<array>[\s\S]*?<\/array>/,
        "",
      );
      const exit = yield* extractProvisioningInfo(withoutTeam).pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = failureError(exit);
        expect(error!.message).toContain("TeamIdentifier");
      }
    }),
  );

  it.effect("fails when Name is missing", () =>
    Effect.gen(function* () {
      const withoutName = VALID_PLIST.replace(/<key>Name<\/key>\s*<string>[^<]+<\/string>/, "");
      const exit = yield* extractProvisioningInfo(withoutName).pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );

  it.effect("picks the first <string> inside TeamIdentifier array even if multiple", () =>
    Effect.gen(function* () {
      const info = yield* extractProvisioningInfo(VALID_PLIST);
      expect(info.teamId).toBe("ABCD1234EF");
      // Second string should NOT be chosen
      expect(info.teamId).not.toBe("XYZ0000000");
    }),
  );

  it.effect("reads the SHA-1 of the certificates the profile holds", () =>
    Effect.gen(function* () {
      const info = yield* extractProvisioningInfo(
        VALID_PLIST.replace("SOMEBASE64DATA==", Buffer.from("certificate").toString("base64")),
      );
      // `printf certificate | shasum`, in the case `security find-identity` prints.
      expect(info.certificateHashes).toStrictEqual(["735AD571C189D7BA84464BF4A9F1D2280175B128"]);
    }),
  );
});

describe(installProvisioningProfile, () => {
  it.effect("leaves a concurrent run's copy of the same profile in place", () =>
    Effect.gen(function* () {
      const profilePath = path.join(
        dirs.mobileDevice,
        "..",
        `${path.basename(dirs.mobileDevice)}.src`,
      );
      yield* Effect.acquireRelease(
        Effect.promise(async () => writeFile(profilePath, VALID_PLIST)),
        () => Effect.promise(async () => rm(profilePath)),
      );
      const list = Effect.promise(async () => readdir(dirs.mobileDevice));
      const [first, second] = [yield* Scope.make(), yield* Scope.make()];
      const install = installProvisioningProfile({ profilePath });

      const kept = yield* install.pipe(Effect.provideService(Scope.Scope, first));
      yield* install.pipe(Effect.provideService(Scope.Scope, second));
      expect(yield* list).toHaveLength(2);

      yield* Scope.close(second, Exit.void);
      expect(yield* list).toStrictEqual([path.basename(kept.installedPath)]);

      yield* Scope.close(first, Exit.void);
      expect(yield* list).toStrictEqual([]);
    }).pipe(Effect.scoped, Effect.provide(quietServices)),
  );
});

describe(requireProfileCertificate, () => {
  const keychain = {
    signingIdentity: "Apple Distribution: Example Corp (ABCDE12345)",
    signingIdentityHash: "AAAA",
  };
  const entry = (targetName: string, certificateHashes: readonly string[]) => ({
    target: { targetName, bundleId: `com.example.${targetName}` },
    installed: { certificateHashes },
  });
  const appStore = (credentialsSource: "local" | "remote") => ({
    credentialsSource,
    distribution: "app-store" as const,
  });

  it.effect("names the targets whose profile lacks the signing certificate", () =>
    Effect.gen(function* () {
      const targets = [entry("App", ["BBBB", "AAAA"]), entry("Widget", ["BBBB"])];
      const remote = yield* Effect.flip(
        requireProfileCertificate(targets, keychain, appStore("remote")),
      );
      expect(remote).toBeInstanceOf(MissingCredentialsError);
      expect(remote.message).toContain('"Widget" (com.example.Widget)');
      expect(remote.message).not.toContain('"App"');
      // Without the distribution the command would rebind the ad-hoc configuration.
      expect(remote.hint).toContain(
        "`better-update credentials configure --platform ios --bundle com.example.Widget --distribution app-store --rebind`",
      );
      expect(remote.hint).not.toContain("com.example.App");
      const local = yield* Effect.flip(
        requireProfileCertificate(targets, keychain, appStore("local")),
      );
      expect(local.hint).toContain("credentials.json");
    }),
  );

  it.effect("accepts profiles that hold the certificate or list none", () =>
    requireProfileCertificate(
      [entry("App", ["AAAA"]), entry("Clip", [])],
      keychain,
      appStore("remote"),
    ),
  );
});
