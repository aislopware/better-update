import { env } from "cloudflare:workers";

import { createOrg } from "../helpers/e2e-org";
import { jsonOf, setupE2EWorker, statusOf } from "../helpers/e2e-worker-pool";

const { del, get, put } = setupE2EWorker();

type Actor = Awaited<ReturnType<typeof createOrg>>["owner"];

const protectedNames = async (actor: Actor): Promise<string[]> => {
  const { items } = await jsonOf(get("/api/environments", actor));
  return items
    .filter((item: { protected: boolean }) => item.protected)
    .map((item: { name: string }) => item.name);
};

// Each protectable credential's table, by the path of its endpoints.
const CREDENTIALS = [
  ["/api/apple-teams", "apple_teams"],
  ["/api/android/upload-keystores", "android_upload_keystores"],
  ["/api/apple/asc-api-keys", "asc_api_keys"],
  ["/api/apple/distribution-certificates", "apple_distribution_certificates"],
  ["/api/apple/pass-type-certificates", "apple_pass_type_certificates"],
  ["/api/apple/pay-certificates", "apple_pay_certificates"],
  ["/api/apple/provisioning-profiles", "apple_provisioning_profiles"],
  ["/api/apple/push-certificates", "apple_push_certificates"],
  ["/api/apple/push-keys", "apple_push_keys"],
  ["/api/google/service-account-keys", "google_service_account_keys"],
] as const;

/** A row with only what its table requires, under the id of the table's name. */
const seedCredential = async (table: string, organizationId: string) => {
  const values: Record<string, string | number> = {
    id: table,
    organization_id: organizationId,
    apple_team_id: "apple_teams",
    apple_team_type: "COMPANY_ORGANIZATION",
    distribution_type: "APP_STORE",
    valid_from: "2026-01-01T00:00:00.000Z",
    valid_until: "2028-01-01T00:00:00.000Z",
    vault_version: 1,
    is_protected: 1,
  };
  const { results } = await env.DB.prepare(`PRAGMA table_info("${table}")`).all<{
    name: string;
    notnull: number;
    dflt_value: string | null;
  }>();
  const columns = results.filter(
    ({ dflt_value: fallback, name, notnull }) =>
      name in values || (notnull === 1 && fallback === null),
  );
  await env.DB.prepare(
    `INSERT INTO "${table}" (${columns.map(({ name }) => `"${name}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
  )
    .bind(...columns.map(({ name }) => values[name] ?? "x"))
    .run();
};

const isProtected = async (table: string) =>
  env.DB.prepare(`SELECT "is_protected" FROM "${table}" WHERE "id" = ?`)
    .bind(table)
    .first<number>("is_protected");

describe("protection toggles", () => {
  let foreignOwner: Actor;
  let maintainer: Actor;
  let admin: Actor;

  beforeAll(async () => {
    const org = await createOrg("protection-roles");
    ({ owner: foreignOwner } = await createOrg("protection-foreign"));
    maintainer = await org.join("maintainer", { role: "maintainer" });
    admin = await org.join("admin");
    await env.DB.prepare(`UPDATE "member" SET "role" = 'admin' WHERE "id" = ?`)
      .bind("protection-roles-member-admin")
      .run();
    // The team first: most of the others are under it.
    const [[, teams], ...others] = CREDENTIALS;
    await seedCredential(teams, org.organizationId);
    await Promise.all(others.map(async ([, table]) => seedCredential(table, org.organizationId)));
  });

  it.each(CREDENTIALS)(
    "lets an org admin unprotect %s, not a maintainer of every project",
    async (path, table) => {
      const toggle = `${path}/${table}/protection`;
      await expect(statusOf(del(toggle, maintainer))).resolves.toBe(403);
      await expect(statusOf(del(toggle, foreignOwner))).resolves.toBe(404);
      await expect(isProtected(table)).resolves.toBe(1);

      await expect(statusOf(del(toggle, admin))).resolves.toBe(200);
      await expect(isProtected(table)).resolves.toBe(0);
      await expect(statusOf(put(toggle, {}, maintainer))).resolves.toBe(403);
      await expect(statusOf(put(toggle, {}, admin))).resolves.toBe(200);
      await expect(isProtected(table)).resolves.toBe(1);
    },
  );

  it("unprotects one environment of one org", async () => {
    const ours = await createOrg("protection-ours");
    const theirs = await createOrg("protection-theirs");
    const developer = await ours.join("developer", { role: "developer" });
    const path = "/api/environments/preview/protection";
    await expect(statusOf(put(path, {}, ours.owner))).resolves.toBe(200);
    await expect(statusOf(put(path, {}, theirs.owner))).resolves.toBe(200);
    await expect(protectedNames(ours.owner)).resolves.toStrictEqual(["preview", "production"]);
    await expect(statusOf(del(path, developer))).resolves.toBe(403);

    await expect(statusOf(del(path, ours.owner))).resolves.toBe(200);
    await expect(protectedNames(ours.owner)).resolves.toStrictEqual(["production"]);
    await expect(protectedNames(theirs.owner)).resolves.toStrictEqual(["preview", "production"]);
  });
});
