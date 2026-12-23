import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { mockFetch } from "../../../../../../tests/helpers/mock-fetch";
import { renderWithQuery } from "../../../../../../tests/helpers/render-with-query";
import { IosCredentialSections } from "./-ios-credential-sections";

const AT = { createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };

const config = (distributionType: string, bound: Record<string, string | null> = {}) => ({
  id: `config-${distributionType}`,
  organizationId: "org-1",
  projectId: "proj-1",
  bundleIdentifier: "com.example.app",
  distributionType,
  appleTeamId: "team-row-1",
  appleDistributionCertificateId: null,
  appleProvisioningProfileId: null,
  applePushKeyId: null,
  ascApiKeyId: null,
  targetName: null,
  parentBundleIdentifier: null,
  ...AT,
  ...bound,
});

const team = {
  id: "team-row-1",
  organizationId: "org-1",
  appleTeamId: "TEAM000001",
  appleTeamType: "COMPANY_ORGANIZATION",
  name: "Example Team",
  protected: false,
  distributionCertificateCount: 0,
  pushKeyCount: 1,
  ascApiKeyCount: 1,
  provisioningProfileCount: 0,
  deviceCount: 0,
  boundProjectIds: [],
  boundProjects: [],
  boundToAllProjects: true,
  ...AT,
};

const pushKey = {
  id: "push-1",
  organizationId: "org-1",
  appleTeamId: "team-row-1",
  keyId: "PUSHKEY001",
  protected: false,
  ...AT,
};

const ascKey = {
  id: "asc-1",
  organizationId: "org-1",
  appleTeamId: "team-row-1",
  keyId: "ASCKEY0001",
  issuerId: null,
  name: "Release key",
  roles: ["ADMIN"],
  protected: false,
  boundProjectIds: [],
  boundProjects: [],
  boundToAllProjects: true,
  ...AT,
};

const renderSections = (configs: readonly unknown[]) => {
  const list = (items: readonly unknown[]) => () => Response.json({ items });
  mockFetch({
    "/api/projects/proj-1/ios-bundle-configurations": list(configs),
    "/api/apple/distribution-certificates": list([]),
    "/api/apple/provisioning-profiles": list([]),
    "/api/apple/push-keys": list([pushKey]),
    "/api/apple/asc-api-keys": list([ascKey]),
    "/api/apple-teams": list([team]),
  });
  renderWithQuery(
    <IosCredentialSections
      orgId="org-1"
      projectId="proj-1"
      projectSlug="demo"
      bundleIdentifier="com.example.app"
    />,
  );
};

describe(IosCredentialSections, () => {
  it("shows the push and App Store Connect keys of the distribution picked", async () => {
    const user = userEvent.setup();
    // The order the server lists them in.
    renderSections([
      config("AD_HOC"),
      config("APP_STORE", { applePushKeyId: "push-1", ascApiKeyId: "asc-1" }),
    ]);

    await expect(screen.findByText("PUSHKEY001")).resolves.toBeInTheDocument();
    expect(screen.getByText("ASCKEY0001")).toBeInTheDocument();
    expect(screen.queryByText(/No push key bound/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Ad-Hoc" }));

    expect(screen.getByText(/No push key bound/)).toBeInTheDocument();
    expect(screen.getByText(/No App Store Connect API key bound/)).toBeInTheDocument();
    expect(screen.queryByText("PUSHKEY001")).not.toBeInTheDocument();
    // Said a second time beside the keys: the tab that names it is a section away.
    expect(screen.getAllByText("Ad-Hoc")).toHaveLength(2);
  });

  it("names the team of a key when the page header cannot", async () => {
    renderSections([
      config("AD_HOC", { appleTeamId: "team-row-2" }),
      config("APP_STORE", { applePushKeyId: "push-1" }),
    ]);

    await expect(screen.findByText("PUSHKEY001")).resolves.toBeInTheDocument();
    expect(screen.getAllByText(/Example Team/).length).toBeGreaterThan(0);
  });

  it("leaves the team to the page header when every distribution shares it", async () => {
    renderSections([config("APP_STORE", { applePushKeyId: "push-1" })]);

    await expect(screen.findByText("PUSHKEY001")).resolves.toBeInTheDocument();
    expect(screen.queryByText(/Example Team/)).not.toBeInTheDocument();
  });

  it("says when the project has no such bundle identifier", async () => {
    renderSections([]);

    await expect(screen.findByText(/com\.example\.app/)).resolves.toBeInTheDocument();
    expect(screen.queryByText("Service credentials")).not.toBeInTheDocument();
  });
});
