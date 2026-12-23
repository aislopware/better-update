import { Effect } from "effect";

import { parseProvisioningProfile } from "./apple-provisioning-profile-parser";

const buildProfile = (body: string) =>
  new TextEncoder().encode(`binary-prefix<?xml version="1.0"?>\n<plist>${body}</plist>trailer`);

describe(parseProvisioningProfile, () => {
  it("parses app-store profile", async () => {
    const plist = `
      <dict>
        <key>TeamIdentifier</key><array><string>ABCDE12345</string></array>
        <key>TeamName</key><string>Example Corp Ltd</string>
        <key>application-identifier</key><string>ABCDE12345.com.example.app</string>
        <key>Name</key><string>Example Distribution</string>
        <key>UUID</key><string>12345678-1234-1234-1234-123456789012</string>
        <key>ExpirationDate</key><date>2027-01-01T00:00:00Z</date>
      </dict>
    `;
    const result = await Effect.runPromise(parseProvisioningProfile(buildProfile(plist)));
    expect(result.appleTeamId).toBe("ABCDE12345");
    expect(result.teamName).toBe("Example Corp Ltd");
    expect(result.bundleIdentifier).toBe("com.example.app");
    expect(result.distributionType).toBe("APP_STORE");
    expect(result.validUntil).toMatch(/2027/);
  });

  it("returns null teamName when TeamName key is absent", async () => {
    const plist = `
      <dict>
        <key>TeamIdentifier</key><array><string>ABCDE12345</string></array>
        <key>application-identifier</key><string>ABCDE12345.com.example.app</string>
      </dict>
    `;
    const result = await Effect.runPromise(parseProvisioningProfile(buildProfile(plist)));
    expect(result.teamName).toBeNull();
  });

  it("parses escaped values and application identifier from Entitlements", async () => {
    const plist = `
      <dict>
        <key>TeamIdentifier</key><array><string>ABCDE12345</string></array>
        <key>Entitlements</key>
        <dict>
          <key>application-identifier</key><string>ABCDE12345.com.example.&amp;app</string>
        </dict>
        <key>Name</key><string>Example &amp; Profile</string>
      </dict>
    `;
    const result = await Effect.runPromise(parseProvisioningProfile(buildProfile(plist)));
    expect(result.bundleIdentifier).toBe("com.example.&app");
    expect(result.profileName).toBe("Example & Profile");
  });

  it("reads non-ASCII names as UTF-8", async () => {
    const plist = `
      <dict>
        <key>TeamIdentifier</key><array><string>ABCDE12345</string></array>
        <key>TeamName</key><string>Société Exemple</string>
        <key>application-identifier</key><string>ABCDE12345.com.example.app</string>
        <key>Name</key><string>Café Ad Hoc ✓</string>
      </dict>
    `;
    const result = await Effect.runPromise(parseProvisioningProfile(buildProfile(plist)));
    expect(result.teamName).toBe("Société Exemple");
    expect(result.profileName).toBe("Café Ad Hoc ✓");
  });

  it("strips an App ID prefix that is not the team id", async () => {
    const plist = `
      <dict>
        <key>ApplicationIdentifierPrefix</key><array><string>ZYXWV98765</string></array>
        <key>TeamIdentifier</key><array><string>ABCDE12345</string></array>
        <key>application-identifier</key><string>ZYXWV98765.com.example.app</string>
      </dict>
    `;
    const result = await Effect.runPromise(parseProvisioningProfile(buildProfile(plist)));
    expect(result.appleTeamId).toBe("ABCDE12345");
    expect(result.bundleIdentifier).toBe("com.example.app");
  });

  it("infers AD_HOC from ProvisionedDevices", async () => {
    const plist = `
      <dict>
        <key>TeamIdentifier</key><array><string>ABCDE12345</string></array>
        <key>application-identifier</key><string>ABCDE12345.com.example.app</string>
        <key>ProvisionedDevices</key><array><string>00008030-001</string></array>
      </dict>
    `;
    const result = await Effect.runPromise(parseProvisioningProfile(buildProfile(plist)));
    expect(result.distributionType).toBe("AD_HOC");
  });

  it("infers DEVELOPMENT from get-task-allow", async () => {
    const plist = `
      <dict>
        <key>TeamIdentifier</key><array><string>ABCDE12345</string></array>
        <key>application-identifier</key><string>ABCDE12345.com.example.app</string>
        <key>ProvisionedDevices</key><array><string>device</string></array>
        <key>get-task-allow</key><true/>
      </dict>
    `;
    const result = await Effect.runPromise(parseProvisioningProfile(buildProfile(plist)));
    expect(result.distributionType).toBe("DEVELOPMENT");
  });

  it("infers ENTERPRISE from ProvisionsAllDevices", async () => {
    const plist = `
      <dict>
        <key>TeamIdentifier</key><array><string>ABCDE12345</string></array>
        <key>application-identifier</key><string>ABCDE12345.com.example.app</string>
        <key>ProvisionsAllDevices</key><true/>
      </dict>
    `;
    const result = await Effect.runPromise(parseProvisioningProfile(buildProfile(plist)));
    expect(result.distributionType).toBe("ENTERPRISE");
  });

  it("infers DEVELOPER_ID from a macOS profile valid on every device", async () => {
    const plist = `
      <dict>
        <key>Platform</key><array><string>OSX</string></array>
        <key>TeamIdentifier</key><array><string>ABCDE12345</string></array>
        <key>ProvisionsAllDevices</key><true/>
        <key>Entitlements</key>
        <dict>
          <key>com.apple.application-identifier</key><string>ABCDE12345.com.example.desktop</string>
          <key>com.apple.developer.team-identifier</key><string>ABCDE12345</string>
        </dict>
      </dict>
    `;
    const result = await Effect.runPromise(parseProvisioningProfile(buildProfile(plist)));
    expect(result.distributionType).toBe("DEVELOPER_ID");
    expect(result.bundleIdentifier).toBe("com.example.desktop");
  });

  it("rejects missing plist", async () => {
    const error = await Effect.runPromise(
      Effect.flip(parseProvisioningProfile(new TextEncoder().encode("no-plist"))),
    );
    expect(error.message).toMatch(/plist/);
  });

  it("rejects missing TeamIdentifier", async () => {
    const plist = `<dict><key>application-identifier</key><string>X.com</string></dict>`;
    const error = await Effect.runPromise(
      Effect.flip(parseProvisioningProfile(buildProfile(plist))),
    );
    expect(error.message).toMatch(/TeamIdentifier/);
  });

  it("rejects missing application-identifier", async () => {
    const plist = `<dict><key>TeamIdentifier</key><array><string>ABCDE12345</string></array></dict>`;
    const error = await Effect.runPromise(
      Effect.flip(parseProvisioningProfile(buildProfile(plist))),
    );
    expect(error.message).toMatch(/application-identifier/);
  });
});
