import type { AppleDistributionCertificate, AppleProvisioningProfile } from "@better-update/api";

import { iosSigningPairs, pickOptionalKey, projectCandidates, unresolved } from "./candidates";

const item = (id: string, boundProjectIds: readonly string[], boundToAllProjects = false) => ({
  id,
  boundProjectIds,
  boundToAllProjects,
});

describe(projectCandidates, () => {
  const mine = item("mine", ["project-a", "project-b"]);
  const everyone = item("everyone", [], true);
  const theirs = item("theirs", ["project-b"]);
  const unbound = item("unbound", []);

  it.each([
    {
      name: "bound ones first",
      items: [unbound, theirs, mine, everyone],
      ids: ["mine", "everyone"],
    },
    { name: "unbound ones when none is bound", items: [theirs, unbound], ids: ["unbound"] },
    { name: "never one of another project", items: [theirs], ids: [] },
  ])("takes $name", ({ items, ids }) => {
    const candidates = projectCandidates(items, "project-a", (entry) => entry);
    expect(candidates.map(({ id }) => id)).toStrictEqual(ids);
  });

  it("takes only what every project may use without a linked project", () => {
    const candidates = projectCandidates([mine, everyone], undefined, (entry) => entry);
    expect(candidates).toStrictEqual([everyone]);
  });

  it("leaves out a credential whose binding is unknown", () => {
    expect(projectCandidates([unbound], "project-a", () => undefined)).toStrictEqual([]);
  });
});

const certificate = (fields: Partial<AppleDistributionCertificate>) =>
  ({
    id: "cert",
    appleTeamId: "team-a",
    certificateType: "IOS_DISTRIBUTION",
    ...fields,
  }) as AppleDistributionCertificate;

const profile = (fields: Partial<AppleProvisioningProfile>) =>
  ({
    id: "profile",
    appleTeamId: "team-a",
    appleDistributionCertificateId: null,
    bundleIdentifier: "com.example.app",
    distributionType: "APP_STORE",
    ...fields,
  }) as AppleProvisioningProfile;

const pairIds = (
  certificates: readonly AppleDistributionCertificate[],
  profiles: readonly AppleProvisioningProfile[],
  distributionType?: string,
) =>
  iosSigningPairs({
    certificates,
    profiles,
    bundleIdentifier: "com.example.app",
    distributionType,
  }).map((pair) => `${pair.profile.id}+${pair.certificate.id}`);

describe(iosSigningPairs, () => {
  it("takes the certificate the profile names, not the newest", () => {
    expect(
      pairIds(
        [certificate({ id: "newest" }), certificate({ id: "named" })],
        [profile({ appleDistributionCertificateId: "named" })],
      ),
    ).toStrictEqual(["profile+named"]);
  });

  it("falls back to certificates of the profile's Apple team that fit its type", () => {
    expect(
      pairIds(
        [
          certificate({ id: "other-team", appleTeamId: "team-b" }),
          certificate({ id: "development", certificateType: "IOS_DEVELOPMENT" }),
          certificate({ id: "mac", certificateType: "DEVELOPER_ID_APPLICATION" }),
          certificate({ id: "same-team" }),
        ],
        [profile({})],
      ),
    ).toStrictEqual(["profile+same-team"]);
  });

  it("ignores macOS profiles and those of other apps or distribution types", () => {
    expect(
      pairIds(
        [certificate({})],
        [
          profile({ id: "mac", distributionType: "DEVELOPER_ID" }),
          profile({ id: "extension", bundleIdentifier: "com.example.app.share" }),
          profile({ id: "ad-hoc", distributionType: "AD_HOC" }),
          profile({ id: "store" }),
        ],
        "APP_STORE",
      ),
    ).toStrictEqual(["store+cert"]);
  });

  it("finds no pair when the named certificate is gone", () => {
    expect(
      pairIds([certificate({})], [profile({ appleDistributionCertificateId: "gone" })]),
    ).toStrictEqual([]);
  });
});

describe(unresolved, () => {
  it.each([
    { distributionType: "APP_STORE", flag: "--distribution app-store`" },
    { distributionType: "AD_HOC", flag: "--distribution ad-hoc`" },
    {
      distributionType: undefined,
      flag: "--distribution <app-store|ad-hoc|development|enterprise>`",
    },
  ])("names the distribution to configure for $distributionType", ({ distributionType, flag }) => {
    const { hint } = unresolved("ios", {
      message: "none",
      hasCredentialsJson: false,
      distributionType,
    });
    expect(hint).toContain(`credentials configure --platform ios ${flag}`);
  });

  it("names none for Android", () => {
    const { hint } = unresolved("android", { message: "none", hasCredentialsJson: false });
    expect(hint).toContain("configure --platform android`");
  });
});

describe(pickOptionalKey, () => {
  const pick = (usable: readonly { id: string }[], matching: readonly { id: string }[]) =>
    pickOptionalKey({
      what: "push key",
      usable,
      matching,
      describe: ({ id }) => `key ${id}`,
      bindFlag: "--bind-push-key",
    });

  it("takes the only match", () => {
    expect(pick([{ id: "1" }, { id: "2" }], [{ id: "2" }])).toStrictEqual({ id: "2" });
  });

  it("has nothing to say when the project has no key", () => {
    expect(pick([], [])).toStrictEqual({});
  });

  it("names the keys it left out", () => {
    const both = [{ id: "1" }, { id: "2" }];
    expect(pick(both, both).warning).toContain("  - 1: key 1\n  - 2: key 2");
    expect(pick([{ id: "3" }], []).warning).toContain("none belongs to the Apple team");
  });
});
