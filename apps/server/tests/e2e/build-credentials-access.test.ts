import { toBase64 } from "@better-update/encoding";
import { env } from "cloudflare:workers";

import { credentialEnvelope } from "../helpers/credential-envelope";
import { createOrg } from "../helpers/e2e-org";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

// Resolving hands out the signing keys of a build. Who may, and which keys.

const { post, put } = setupE2EWorker();

const APP = "com.example.signed";
const TEAM = "ABCDE12345";

type Actor = Awaited<ReturnType<typeof createOrg>>["owner"];

const mobileprovision = () =>
  toBase64(
    new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>TeamIdentifier</key><array><string>${TEAM}</string></array>
<key>application-identifier</key><string>${TEAM}.${APP}</string>
<key>Name</key><string>Signed</string>
<key>UUID</key><string>${crypto.randomUUID()}</string>
<key>ExpirationDate</key><date>2036-01-01T00:00:00Z</date>
</dict></plist>`),
  );

const create = async (actor: Actor, path: string, body: unknown) => {
  const response = await post(path, body, actor);
  expect([path, response.status]).toStrictEqual([path, 201]);
  return response.json<{ id: string; appleTeamId: string }>();
};

const resolve = async (actor: Actor, projectId: string, build: Record<string, string>) =>
  post(`/api/projects/${projectId}/build-credentials/resolve`, build, actor);

const IOS = { platform: "ios", bundleIdentifier: APP, distributionType: "APP_STORE" };
const ANDROID = { platform: "android", applicationIdentifier: APP };

/** A project whose iOS and Android builds are ready to sign, and a second one. */
const setup = async (slug: string) => {
  const org = await createOrg(slug);
  const projectId = await org.createProject("app");
  const other = await org.createProject("other");
  const certificate = await create(org.owner, "/api/apple/distribution-certificates", {
    ...credentialEnvelope(),
    serialNumber: slug,
    appleTeamIdentifier: TEAM,
    validFrom: "2026-01-01T00:00:00Z",
    validUntil: "2036-01-01T00:00:00Z",
    projectId,
  });
  const profile = await create(org.owner, "/api/apple/provisioning-profiles", {
    profileBase64: mobileprovision(),
    appleDistributionCertificateId: certificate.id,
  });
  await create(org.owner, `/api/projects/${projectId}/ios-bundle-configurations`, {
    bundleIdentifier: APP,
    distributionType: "APP_STORE",
    appleTeamId: certificate.appleTeamId,
    appleDistributionCertificateId: certificate.id,
    appleProvisioningProfileId: profile.id,
  });
  const app = await create(
    org.owner,
    `/api/projects/${projectId}/android-application-identifiers`,
    {
      packageName: APP,
    },
  );
  const addKeystore = async (name: string) => {
    const { id } = await create(org.owner, "/api/android/upload-keystores", {
      ...credentialEnvelope(),
      keyAlias: name,
      validUntil: "2036-01-01T00:00:00Z",
      projectId,
    });
    await create(org.owner, `/api/android-application-identifiers/${app.id}/build-credentials`, {
      name,
      isDefault: name === "release",
      androidUploadKeystoreId: id,
    });
    return id;
  };
  const keystores = {
    staging: await addKeystore("staging"),
    release: await addKeystore("release"),
  };
  const statuses = async (actor: Actor) => {
    const answers = [
      await resolve(actor, projectId, IOS),
      await resolve(actor, projectId, ANDROID),
    ];
    return answers.map(({ status }) => status);
  };
  return { ...org, keystores, other, projectId, statuses };
};

const seal = async (table: string, organizationId: string) =>
  env.DB.prepare(`UPDATE "${table}" SET "is_protected" = 1 WHERE "organization_id" = ?`)
    .bind(organizationId)
    .run();

describe("the signing keys of a build", () => {
  it("go to a developer of the project, not to a reporter or an outsider", async () => {
    const { join, other, projectId, statuses } = await setup("signing-roles");
    const developer = await join("dev", { role: "developer", projectId });
    const reporter = await join("reader", { role: "reporter", projectId });
    const outsider = await join("outsider", { role: "maintainer", projectId: other });
    await expect(statuses(developer)).resolves.toStrictEqual([200, 200]);
    await expect(statuses(reporter)).resolves.toStrictEqual([403, 403]);
    await expect(statuses(outsider)).resolves.toStrictEqual([403, 403]);
  });

  it.each([["apple_distribution_certificates"], ["apple_provisioning_profiles"]])(
    "take a maintainer once a row of %s is protected",
    async (table) => {
      const { join, organizationId, projectId, statuses } = await setup(
        `signing-${table.slice(6, 12)}`,
      );
      const developer = await join("dev", { role: "developer", projectId });
      const maintainer = await join("max", { role: "maintainer", projectId });
      await seal(table, organizationId);
      await seal("android_upload_keystores", organizationId);
      await expect(statuses(developer)).resolves.toStrictEqual([403, 403]);
      await expect(statuses(maintainer)).resolves.toStrictEqual([200, 200]);
    },
  );

  // A credential shared with all projects covers new ones too, protected or not:
  // whoever creates a project is its maintainer, and builds it with them.
  it("reach the maintainer of a new project once they are shared with all projects", async () => {
    const { join, keystores, organizationId, owner } = await setup("signing-shared");
    const keystore = keystores.release;
    const shared = await put(
      `/api/credential-bindings/all-projects/androidUploadKeystore/${keystore}`,
      {},
      owner,
    );
    expect(shared.status).toBe(201);
    await seal("android_upload_keystores", organizationId);

    const member = await join("plain");
    const project = await create(member, "/api/projects", { name: "New", slug: "new" });
    const app = await create(
      member,
      `/api/projects/${project.id}/android-application-identifiers`,
      {
        packageName: APP,
      },
    );
    await create(member, `/api/android-application-identifiers/${app.id}/build-credentials`, {
      name: "release",
      isDefault: true,
      androidUploadKeystoreId: keystore,
    });
    const resolved = await resolve(member, project.id, ANDROID);
    expect(resolved.status).toBe(200);
  });

  it("are kept back while the vault waits for a rotation", async () => {
    const { organizationId, owner, statuses } = await setup("signing-pending");
    await env.DB.prepare(
      `INSERT INTO "org_vaults" ("organization_id", "vault_version", "rotation_pending") VALUES (?, 1, 1)`,
    )
      .bind(organizationId)
      .run();
    await expect(statuses(owner)).resolves.toStrictEqual([409, 409]);
  });

  it("are kept back once the project is no longer bound to them", async () => {
    const { organizationId, owner, statuses } = await setup("signing-unbound");
    await env.DB.prepare(`DELETE FROM "project_credential_binding" WHERE "organization_id" = ?`)
      .bind(organizationId)
      .run();
    await expect(statuses(owner)).resolves.toStrictEqual([403, 403]);
  });

  it("are the ones of the build profile that was asked for", async () => {
    const { keystores, owner, projectId } = await setup("signing-profile");
    const keystoreOf = async (buildProfile: string) => {
      const response = await resolve(owner, projectId, { ...ANDROID, buildProfile });
      const { keystore } = await response.json<{ keystore: { id: string } }>();
      return keystore.id;
    };
    await expect(keystoreOf("staging")).resolves.toBe(keystores.staging);
    await expect(keystoreOf("release")).resolves.toBe(keystores.release);
  });
});
