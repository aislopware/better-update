import { easBuildAliases, withBuildIdentity } from "./build-identity-env";

describe(easBuildAliases, () => {
  it("mirrors the identity vars eas build --local sets", () => {
    expect(
      easBuildAliases({
        BETTER_UPDATE_BUILD: "1",
        BETTER_UPDATE_BUILD_PLATFORM: "android",
        BETTER_UPDATE_BUILD_PROFILE: "staging",
        BETTER_UPDATE_BUILD_GIT_COMMIT_HASH: "abc123",
        BETTER_UPDATE_BUILD_WORKINGDIR: "/tmp/staging",
        BETTER_UPDATE_BUILD_ANDROID_VERSION_NAME: "1.2.3",
        BETTER_UPDATE_BUILD_ANDROID_VERSION_CODE: "42",
      }),
    ).toStrictEqual({
      EAS_BUILD: "1",
      EAS_BUILD_PLATFORM: "android",
      EAS_BUILD_PROFILE: "staging",
      EAS_BUILD_GIT_COMMIT_HASH: "abc123",
      EAS_BUILD_WORKINGDIR: "/tmp/staging",
      EAS_BUILD_ANDROID_VERSION_NAME: "1.2.3",
      EAS_BUILD_ANDROID_VERSION_CODE: "42",
    });
  });

  it("does not claim an EAS runner or an Expo project id", () => {
    const aliases = easBuildAliases({
      BETTER_UPDATE_BUILD_RUNNER: "cli",
      BETTER_UPDATE_BUILD_PROJECT_ID: "00000000-0000-4000-8000-000000000000",
      EXPO_NO_GIT_STATUS: "1",
    });
    expect(aliases).toStrictEqual({});
  });
});

describe(withBuildIdentity, () => {
  it("sets EAS_BUILD so app configs gated on it validate their env", () => {
    const env = withBuildIdentity({ API_URL: "https://example.com" }, { BETTER_UPDATE_BUILD: "1" });
    expect(env).toStrictEqual({
      EAS_BUILD: "1",
      API_URL: "https://example.com",
      BETTER_UPDATE_BUILD: "1",
    });
  });

  it("keeps an EAS_BUILD* value the user set (the opt-out)", () => {
    const env = withBuildIdentity({ EAS_BUILD: "" }, { BETTER_UPDATE_BUILD: "1" });
    expect(env["EAS_BUILD"]).toBe("");
  });

  it("lets the BETTER_UPDATE_BUILD* identity win over the user's env", () => {
    const env = withBuildIdentity(
      { BETTER_UPDATE_BUILD_PROFILE: "spoofed" },
      { BETTER_UPDATE_BUILD_PROFILE: "staging" },
    );
    expect(env["BETTER_UPDATE_BUILD_PROFILE"]).toBe("staging");
    expect(env["EAS_BUILD_PROFILE"]).toBe("staging");
  });

  it("adds later-stage vars without dropping earlier mirrors", () => {
    const first = withBuildIdentity({}, { BETTER_UPDATE_BUILD: "1" });
    const second = withBuildIdentity(first, { BETTER_UPDATE_BUILD_WORKINGDIR: "/tmp/staging" });
    expect(second["EAS_BUILD"]).toBe("1");
    expect(second["EAS_BUILD_WORKINGDIR"]).toBe("/tmp/staging");
  });
});
