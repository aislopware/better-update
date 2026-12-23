import { env } from "cloudflare:workers";

import { credentialEnvelope } from "../helpers/credential-envelope";
import { createOrg } from "../helpers/e2e-org";
import { jsonOf, setupE2EWorker, statusOf } from "../helpers/e2e-worker-pool";

const { del, get, post, put } = setupE2EWorker();

let created = 0;

/** An org with one project, a team-less ASC key and a maintainer of the project. */
const setup = async () => {
  created += 1;
  const org = await createOrg(`bind-all-${created}`);
  const projectId = await org.createProject("app");
  const uploaded = await post(
    "/api/apple/asc-api-keys",
    {
      ...credentialEnvelope(),
      name: "Shared key",
      keyId: `ASCKEY${String(created).padStart(4, "0")}`,
      issuerId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    },
    org.owner,
  );
  expect(uploaded.status).toBe(201);
  const { id: keyId } = await uploaded.json();
  const maintainer = await org.join("maintainer", { role: "maintainer", projectId });
  return {
    ...org,
    maintainer,
    keyId,
    path: `/api/credential-bindings/all-projects/ascApiKey/${keyId}`,
  };
};

const visibleKeys = async (actor: { cookie: string }): Promise<string[]> => {
  const { items } = await jsonOf(get("/api/apple/asc-api-keys", actor));
  return items.map(({ id }: { id: string }) => id);
};

describe("binding a credential to all projects", () => {
  it("opens it to every project and closes it again, audited once each", async () => {
    const { keyId, maintainer, owner, path } = await setup();
    await expect(visibleKeys(maintainer)).resolves.toStrictEqual([]);

    const bound = await put(path, {}, owner);
    expect(bound.status).toBe(201);
    const { id } = await bound.json();
    await expect(jsonOf(put(path, {}, owner))).resolves.toMatchObject({ id });
    await expect(visibleKeys(maintainer)).resolves.toStrictEqual([keyId]);

    await expect(statusOf(del(path, owner))).resolves.toBe(200);
    await expect(statusOf(del(path, owner))).resolves.toBe(404);
    await expect(visibleKeys(maintainer)).resolves.toStrictEqual([]);

    const audited = await env.DB.prepare(
      `SELECT "action" FROM "audit_logs" WHERE "resource_type" = 'credentialBinding' AND "resource_id" = ? ORDER BY "created_at"`,
    )
      .bind(keyId)
      .all<{ action: string }>();
    expect(audited.results.map((row) => row.action)).toStrictEqual([
      "credentialBinding.create",
      "credentialBinding.delete",
    ]);
  });

  it("is for org admins, within their own org", async () => {
    const ours = await setup();
    const theirs = await setup();
    await expect(statusOf(put(ours.path, {}, ours.maintainer))).resolves.toBe(403);
    await expect(statusOf(put(theirs.path, {}, ours.owner))).resolves.toBe(404);

    await expect(statusOf(put(ours.path, {}, ours.owner))).resolves.toBe(201);
    await expect(statusOf(del(ours.path, ours.maintainer))).resolves.toBe(403);
    await expect(statusOf(del(ours.path, theirs.owner))).resolves.toBe(404);
    await expect(visibleKeys(ours.maintainer)).resolves.toStrictEqual([ours.keyId]);
  });
});
