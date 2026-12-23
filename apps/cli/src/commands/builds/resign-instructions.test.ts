import { resignInstructions } from "./resign-instructions";

const base = {
  buildId: "build-1",
  artifactUrl: "https://example.com/build.ipa",
  buildProfile: "preview",
};

describe(resignInstructions, () => {
  const resolved = resignInstructions({
    ...base,
    profilePath: "/tmp/my new.mobileprovision",
    appleTeamIdentifier: "ABCDE12345",
  });

  it("looks the identity up in the Keychain instead of inventing one", () => {
    expect(resolved).toContain("security find-identity -v -p codesigning");
    expect(resolved).toContain("ends in (ABCDE12345)");
    expect(resolved).not.toMatch(/Distribution: /u);
    expect(resolved).toContain('--signing_identity "<SHA-1>"');
    expect(resolved.match(/codesign -f -s "<SHA-1>"/gu)).toHaveLength(2);
  });

  it("signs with the profile's Entitlements dictionary, from a regular file", () => {
    expect(resolved).toContain(
      'security cms -D -i "/tmp/my new.mobileprovision" -o /tmp/profile.plist',
    );
    expect(resolved).toContain(
      "plutil -extract Entitlements xml1 -o /tmp/entitlements.plist /tmp/profile.plist",
    );
    expect(resolved).toContain("--entitlements /tmp/entitlements.plist");
    expect(resolved).not.toContain("<(");
  });

  it("uploads the result of either way with flags `builds upload` has", () => {
    expect(resolved).toContain("fastlane sigh resign /tmp/resigned.ipa");
    expect(resolved).toContain("zip -qr /tmp/resigned.ipa Payload");
    expect(resolved).toContain(
      'better-update builds upload /tmp/resigned.ipa --platform ios --profile "preview"',
    );
  });

  it("leaves placeholders for what was not looked up", () => {
    const text = resignInstructions({
      ...base,
      profilePath: undefined,
      appleTeamIdentifier: undefined,
    });
    expect(text).toContain('"/path/to/new.mobileprovision"');
    expect(text).toContain("ends in (<TEAM ID>)");
  });
});
