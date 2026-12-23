import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";

import { runTool } from "./exec-tool";
import { pickAppInfoPlistEntry, readIpaVersionInfo } from "./ipa-info";
import { buildPlistXml } from "./plist";
import { fakeTools, scopedTempDir } from "./test-fake-tools";

describe(pickAppInfoPlistEntry, () => {
  it("picks the top-level app bundle Info.plist", () => {
    const entries = [
      "Payload/",
      "Payload/Example.app/",
      "Payload/Example.app/Info.plist",
      "Payload/Example.app/Example",
    ];
    expect(pickAppInfoPlistEntry(entries)).toBe("Payload/Example.app/Info.plist");
  });

  it("ignores nested framework and extension Info.plists", () => {
    const entries = [
      "Payload/Example.app/Frameworks/Hermes.framework/Info.plist",
      "Payload/Example.app/PlugIns/Widget.appex/Info.plist",
      "Payload/Example.app/Info.plist",
    ];
    expect(pickAppInfoPlistEntry(entries)).toBe("Payload/Example.app/Info.plist");
  });

  it("tolerates surrounding whitespace from unzip output", () => {
    expect(pickAppInfoPlistEntry(["  Payload/My App.app/Info.plist  "])).toBe(
      "Payload/My App.app/Info.plist",
    );
  });

  it("returns undefined when no app Info.plist is present", () => {
    expect(pickAppInfoPlistEntry(["Payload/", "Payload/Example.app/Example"])).toBeUndefined();
  });
});

describe(readIpaVersionInfo, () => {
  // Without the pattern the listing is as long as that of an app with many assets.
  const UNZIP = `
if [ "$1" = "-Z1" ]; then
  if [ "$3" != "Payload/*.app/Info.plist" ]; then
    head -c 100000000 /dev/zero | tr '\\\\0' x
  elif [ "$2" = "empty.ipa" ]; then exit 11
  elif [ "$2" = "broken.ipa" ]; then echo "End-of-central-directory signature not found" >&2; exit 9
  else printf 'Payload/App.app/Watch/W.app/Info.plist\\nPayload/App.app/Info.plist\\n'; fi
  exit
fi
[ "$3" = "Payload/App.app/Info.plist" ] && cat <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleVersion</key><string>42</string>
<key>CFBundleShortVersionString</key><string>1.2.0</string>
</dict></plist>
PLIST`;

  it.effect("lists only the app Info.plists, however many files the app has", () =>
    Effect.gen(function* () {
      yield* fakeTools({ unzip: UNZIP });
      expect(yield* readIpaVersionInfo("big.ipa")).toStrictEqual({
        buildVersion: "42",
        shortVersion: "1.2.0",
      });
    }),
  );

  it.effect("tells an archive without an app from one it cannot read", () =>
    Effect.gen(function* () {
      yield* fakeTools({ unzip: UNZIP });
      const empty = yield* Effect.flip(readIpaVersionInfo("empty.ipa"));
      expect(empty.message).toContain("No app Info.plist");
      const broken = yield* Effect.flip(readIpaVersionInfo("broken.ipa"));
      expect(broken.message).toContain("Could not read the IPA at broken.ipa: End-of-central");
    }),
  );
});

// An IPA is read only on macOS, with the `unzip` that comes with it.
describe.skipIf(process.platform !== "darwin")("readIpaVersionInfo of a real archive", () => {
  it.effect.each<string>([
    "App [Beta]",
    String.raw`A\B`,
    "What? *New*",
    "\u00DCber",
    "\u65E5\u672C\u8A9E",
    "It\u2019s",
  ])("reads an app called %s in a UTF-8 locale", (name) =>
    Effect.gen(function* () {
      const dir = yield* scopedTempDir;
      const app = path.join(dir, "Payload", `${name}.app`);
      const ipa = path.join(dir, "app.ipa");
      yield* Effect.promise(async () => {
        await mkdir(app, { recursive: true });
        await writeFile(path.join(app, "Info.plist"), buildPlistXml({ CFBundleVersion: "42" }));
      });
      yield* runTool("ditto", ["-c", "-k", "--keepParent", path.join(dir, "Payload"), ipa]);
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          vi.stubEnv("LC_ALL", "en_US.UTF-8");
        }),
        () => Effect.sync(() => vi.unstubAllEnvs()),
      );
      const info = yield* readIpaVersionInfo(ipa);
      expect(info.buildVersion).toBe("42");
    }),
  );
});
