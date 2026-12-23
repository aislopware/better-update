import { waitFor } from "@testing-library/react";

import { mockFetch } from "../../../../tests/helpers/mock-fetch";
import { renderRoute } from "../../../../tests/helpers/render-route";
import { Route as AndroidRoute } from "./projects/$projectSlug/credentials.android.$packageName";
import { Route as CredentialsRoute } from "./projects/$projectSlug/credentials.index";
import { Route as IosRoute } from "./projects/$projectSlug/credentials.ios.$bundleIdentifier";
import { Route as RuntimeRoute } from "./projects/$projectSlug/runtimes/$version";
import { Route as VaultAccessRoute } from "./vault-access";

const { authClientModule, listMembers } = vi.hoisted(() => ({
  authClientModule: "../../../lib/auth-client",
  listMembers: vi.fn<() => Promise<unknown>>(),
}));
vi.mock(authClientModule, async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authClient: { organization: { listMembers } },
}));

const never = async () => new Promise<Response>(() => {});
const project = { project: { id: "proj-1", slug: "demo", name: "Demo" } };

const IDENTIFIERS = "/api/projects/proj-1/android-application-identifiers";
const identifier = {
  id: "identifier-1",
  organizationId: "org-1",
  projectId: "proj-1",
  packageName: "com.example.app",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const iosConfiguration = {
  id: "config-1",
  organizationId: "org-1",
  projectId: "proj-1",
  bundleIdentifier: "com.example.app",
  distributionType: "APP_STORE",
  appleTeamId: "team-1",
  appleDistributionCertificateId: null,
  appleProvisioningProfileId: null,
  applePushKeyId: null,
  ascApiKeyId: null,
  targetName: null,
  parentBundleIdentifier: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

/** Answers only the given routes, and tells which paths were asked for. */
const mockUnanswered = (answered: Record<string, () => Response> = {}) => {
  const paths = new Set<string>();
  const fetched = mockFetch({});
  fetched.mockImplementation(async (input) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input, "http://localhost");
    paths.add(pathname);
    return answered[pathname]?.() ?? never();
  });
  return paths;
};

// A component that suspends on one query does not reach the next, so requests
// that do not need each other have to be asked for in one go. Nothing answers
// here: whatever is missing would have been sent only after a first answer.
describe("requests a page sends together", () => {
  it("vault access", async () => {
    const paths = mockUnanswered();
    listMembers.mockImplementation(never);
    renderRoute(VaultAccessRoute, { path: "/vault-access", url: "/vault-access" });

    await waitFor(() => {
      expect([...paths]).toStrictEqual(
        expect.arrayContaining([
          "/api/vault",
          "/api/vault/wraps",
          "/api/encryption-keys",
          "/api/robot-accounts",
        ]),
      );
    });
    expect(listMembers).toHaveBeenCalledTimes(1);
  });

  it("vault access, for the separate env vault", async () => {
    listMembers.mockResolvedValue({
      data: { members: [], total: 0 },
      error: null,
    });
    const paths = mockUnanswered({
      "/api/vault": () =>
        Response.json({
          organizationId: "org-1",
          vaultVersion: 1,
          rotationPending: false,
          rotationPendingSince: null,
          rotationPendingReason: null,
          envVaultVersion: 1,
          envVaultCutoverAt: "2026-01-01T00:00:00.000Z",
          envRotationPending: false,
          envRotationPendingSince: null,
          envRotationPendingReason: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        }),
      "/api/vault/wraps": () =>
        Response.json({
          vaultVersion: 1,
          recipients: [{ userEncryptionKeyId: "key-1", createdAt: "2026-01-01T00:00:00.000Z" }],
        }),
      "/api/encryption-keys": () => Response.json({ items: [] }),
    });
    renderRoute(VaultAccessRoute, { path: "/vault-access", url: "/vault-access" });

    await waitFor(() => {
      expect([...paths]).toStrictEqual(
        expect.arrayContaining(["/api/env-vault/wraps", "/api/account-keys"]),
      );
    });
  });

  it("a runtime", async () => {
    const paths = mockUnanswered();
    renderRoute(RuntimeRoute, {
      path: "/projects/$projectSlug/runtimes/$version",
      url: "/projects/demo/runtimes/1.0.0",
      context: project,
    });

    await waitFor(() => {
      expect([...paths]).toStrictEqual(expect.arrayContaining(["/api/builds", "/api/updates"]));
    });
  });

  it("the credentials of a project", async () => {
    const paths = mockUnanswered();
    renderRoute(CredentialsRoute, {
      path: "/projects/$projectSlug/credentials",
      url: "/projects/demo/credentials",
      context: project,
    });

    await waitFor(() => {
      expect([...paths]).toStrictEqual(
        expect.arrayContaining([
          IDENTIFIERS,
          "/api/android/upload-keystores",
          "/api/projects/proj-1/ios-bundle-configurations",
          "/api/apple-teams",
        ]),
      );
    });
  });

  it("an Android identifier, once it is known to exist", async () => {
    const paths = mockUnanswered({ [IDENTIFIERS]: () => Response.json({ items: [identifier] }) });
    renderRoute(AndroidRoute, {
      path: "/projects/$projectSlug/credentials/android/$packageName",
      url: "/projects/demo/credentials/android/com.example.app",
      context: project,
    });

    await waitFor(() => {
      expect([...paths]).toStrictEqual(
        expect.arrayContaining([
          "/api/android-application-identifiers/identifier-1/build-credentials",
          "/api/android/upload-keystores",
          "/api/google/service-account-keys",
        ]),
      );
    });
  });

  it("an iOS bundle identifier, once it is known to exist", async () => {
    const paths = mockUnanswered({
      "/api/projects/proj-1/ios-bundle-configurations": () =>
        Response.json({ items: [iosConfiguration] }),
    });
    renderRoute(IosRoute, {
      path: "/projects/$projectSlug/credentials/ios/$bundleIdentifier",
      url: "/projects/demo/credentials/ios/com.example.app",
      context: project,
    });

    await waitFor(() => {
      expect([...paths]).toStrictEqual(
        expect.arrayContaining([
          "/api/apple/distribution-certificates",
          "/api/apple/provisioning-profiles",
          "/api/apple/push-keys",
          "/api/apple/asc-api-keys",
          "/api/apple-teams",
        ]),
      );
    });
  });
});
