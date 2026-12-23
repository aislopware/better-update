import { credentialEnvelope } from "../helpers/credential-envelope";
import { createOrg } from "../helpers/e2e-org";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

import type { JsonResponse } from "../helpers/e2e-worker-pool";

// Any member may create a project and becomes its Maintainer, and a credential
// shared with all projects covers that project too. Deleting it would take it
// from everybody, so that is for org admins, whatever role the caller holds.

const { del, get, patch, post, put } = setupE2EWorker();

type Actor = Record<string, string>;

const VALIDITY = { validFrom: "2026-01-01T00:00:00Z", validUntil: "2036-01-01T00:00:00Z" };

const KINDS = [
  {
    kind: "Google service account key",
    path: "/api/google/service-account-keys",
    body: { clientEmail: "ci@example.com", privateKeyId: "key-1", googleProjectId: "example" },
    binding: "googleServiceAccountKey",
    download: "download",
  },
  {
    kind: "upload keystore",
    path: "/api/android/upload-keystores",
    body: { keyAlias: "release", validUntil: VALIDITY.validUntil },
    binding: "androidUploadKeystore",
    download: "download",
  },
  {
    kind: "distribution certificate, through its Apple team",
    path: "/api/apple/distribution-certificates",
    body: { serialNumber: "SERIAL01", appleTeamIdentifier: "ABCDE12345", ...VALIDITY },
    binding: "appleTeam",
    download: "download",
  },
  {
    kind: "App Store Connect key without a team",
    path: "/api/apple/asc-api-keys",
    body: { name: "Shared", keyId: "ASCKEY0001", issuerId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" },
    binding: "ascApiKey",
    download: "credentials",
  },
] as const;

type Kind = (typeof KINDS)[number];

const ok = async (response: Promise<JsonResponse>) => {
  const answer = await response;
  expect(answer.status).toBeOneOf([200, 201]);
  return answer.json();
};

/** Upload a credential as the owner; its path and the resource its bindings name. */
const upload = async ({ binding, body, path }: Kind, owner: Actor) => {
  const created = await ok(post(path, { ...credentialEnvelope(), ...body }, owner));
  const resourceId: string = binding === "appleTeam" ? created.appleTeamId : created.id;
  return {
    path: `${path}/${created.id}`,
    allProjects: `/api/credential-bindings/all-projects/${binding}/${resourceId}`,
    inProject: (projectId: string) =>
      `/api/projects/${projectId}/credential-bindings/${binding}/${resourceId}`,
  };
};

const createProject = async (slug: string, actor: Actor): Promise<string> => {
  const { id } = await ok(post("/api/projects", { name: slug, slug }, actor));
  return id;
};

const maintainerRobot = async (projectId: string, actor: Actor): Promise<Actor> => {
  const { bearerSecret } = await ok(
    post(
      "/api/robot-accounts",
      {
        name: "ci",
        projectId,
        role: "maintainer",
        publicKey: `age1${crypto.randomUUID()}`,
        fingerprint: `SHA256:${crypto.randomUUID()}`,
      },
      actor,
    ),
  );
  return { authorization: `Bearer ${bearerSecret}` };
};

describe.each(KINDS)("a protected $kind shared with all projects", (kind) => {
  const slug = kind.binding.toLowerCase();

  it("is deleted by an org admin only", async () => {
    const { join, owner } = await createOrg(`shared-${slug}`);
    const credential = await upload(kind, owner);
    await ok(put(credential.allProjects, {}, owner));
    await ok(put(`${credential.path}/protection`, {}, owner));
    const downloadBy = async (actor: Actor) => {
      const { status } = await get(`${credential.path}/${kind.download}`, actor);
      return status;
    };

    const member = await join("plain");
    await expect(downloadBy(member)).resolves.toBe(403);
    const before = await del(credential.path, member);
    expect(before.status).toBe(403);

    const projectId = await createProject("mine", member);
    // By decision: an all-projects binding covers every project, this one included,
    // and decrypting still takes vault access. Only the delete is held back.
    await expect(downloadBy(member)).resolves.toBe(200);

    // Naming the project as well does not make the credential the project's own.
    await ok(put(credential.inProject(projectId), {}, owner));
    const refused = {
      "the project's creator": member,
      "a maintainer robot of the project": await maintainerRobot(projectId, member),
      "a maintainer of all projects": await join("everywhere", { role: "maintainer" }),
    };
    const answers = await Promise.all(
      Object.entries(refused).map(async ([who, actor]) => {
        const response = await del(credential.path, actor);
        const { message } = await response.json();
        return [who, response.status, message];
      }),
    );
    const explained = expect.stringContaining(
      "this credential is shared with all projects, so only an org admin can delete it",
    );
    expect(answers).toStrictEqual(Object.keys(refused).map((who) => [who, 403, explained]));
    await expect(downloadBy(owner)).resolves.toBe(200);

    const admin = await join("admin");
    await ok(patch(`/api/members/shared-${slug}-member-admin`, { role: "admin" }, owner));
    const deleted = await del(credential.path, admin);
    expect(deleted.status).toBe(200);
    await expect(downloadBy(owner)).resolves.toBe(404);
  });

  it("is a maintainer's to delete once it is bound to their project alone", async () => {
    const { createProject: createOwned, join, owner } = await createOrg(`named-${slug}`);
    const projectId = await createOwned("app");
    const maintainer = await join("maintainer", { role: "maintainer", projectId });
    const credential = await upload(kind, owner);
    await ok(put(credential.inProject(projectId), {}, owner));
    await ok(put(credential.allProjects, {}, owner));
    const shared = await del(credential.path, maintainer);
    expect(shared.status).toBe(403);

    await ok(del(credential.allProjects, owner));
    const deleted = await del(credential.path, maintainer);
    expect(deleted.status).toBe(200);
  });
});
