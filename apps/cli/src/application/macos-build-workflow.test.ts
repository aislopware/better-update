import { classifyMacosArtifact } from "../lib/macos-notary";
import { pendingNotarizationHint } from "./macos-build-workflow";

import type { FinishedMacosBuild } from "./macos-build-finish";

const pending = (format: FinishedMacosBuild["format"]) => ({
  format,
  appInfo: {
    name: "My App",
    bundleId: "com.example.app",
    version: "1.0.0",
    buildNumber: "1",
    minimumSystemVersion: undefined,
    architectures: ["arm64"],
    sparklePublicKey: undefined,
  },
  notarization: { status: "pending", submissionId: "sub-1", stapled: false } as const,
});

/** The path the printed command staples. */
const notarizeTarget = (hint: string | undefined) =>
  /macos notarize "(?<target>[^"]+)" --submission-id sub-1/u.exec(hint ?? "")?.groups?.["target"];

describe(pendingNotarizationHint, () => {
  it.each(["dmg", "pkg"] as const)("staples the exported .%s itself", (format) => {
    const exported = `/out/My-1.0.0.${format}`;
    expect(notarizeTarget(pendingNotarizationHint(pending(format), exported))).toBe(exported);
  });

  it.each([
    ["zip", "/out/My-1.0.0.zip"],
    ["tar.gz", "/out/My-1.0.0.app.tar.gz"],
  ] as const)("staples the app inside a .%s, which carries no ticket", (format, exported) => {
    const target = notarizeTarget(pendingNotarizationHint(pending(format), exported));
    expect(target).toBe("My App.app");
    expect(classifyMacosArtifact(target ?? "")).toBe("app");
  });

  it("says nothing for a build that is not pending", () => {
    expect(
      pendingNotarizationHint(
        { ...pending("dmg"), notarization: { status: "accepted", stapled: true } },
        undefined,
      ),
    ).toBeUndefined();
  });
});
