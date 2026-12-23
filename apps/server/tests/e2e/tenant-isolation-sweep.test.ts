import { ManagementApi } from "@better-update/api";
import { env } from "cloudflare:workers";
import { OpenApi } from "effect/http-api";

import { createOrg } from "../helpers/e2e-org";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

/* eslint-disable no-await-in-loop -- each request is judged by what it changed in the database, so the next one has to wait. */

// Every endpoint of the management API is called with another organization's ids,
// and with the caller's own while a second organization looks on. New endpoints are
// covered as soon as they exist.

const { del, get, patch, post, put } = setupE2EWorker();

const TAG = "VICTIM";

/** Tables of one tenant, parents first. */
const TABLES = [
  "environments",
  "branches",
  "channels",
  "assets",
  "updates",
  "update_assets",
  "update_sourcemaps",
  "apple_teams",
  "devices",
  "device_registration_requests",
  "apple_distribution_certificates",
  "apple_provisioning_profiles",
  "apple_push_keys",
  "apple_push_certificates",
  "apple_pay_certificates",
  "apple_pass_type_certificates",
  "asc_api_keys",
  "google_service_account_keys",
  "android_upload_keystores",
  "ios_bundle_configurations",
  "ios_app_metadata",
  "android_application_identifiers",
  "android_build_credentials",
  "webhooks",
  "env_vars",
  "env_var_revisions",
  "env_var_descriptions",
  "builds",
  "build_artifacts",
  "build_install_artifacts",
  "build_debug_artifacts",
  "desktop_build_deltas",
  "desktop_releases",
  "submissions",
  "robot_account",
  "project_member",
  "invitation",
  "invitation_project_grant",
  "project_credential_binding",
  "org_credential_binding",
  "protected_environment",
  "org_vaults",
  "user_encryption_keys",
  "org_vault_key_wraps",
  "org_env_vault_key_wraps",
] as const;

/** Cells whose value the schema or the API constrains; every other one is generated. */
const CELLS: Readonly<Record<string, string | number | null>> = {
  "android_upload_keystores.keystore_type": "JKS",
  "apple_distribution_certificates.certificate_type": "IOS_DISTRIBUTION",
  "asc_api_keys.issuer_id": "11111111-1111-4111-8111-111111111111",
  "asc_api_keys.roles": "[]",
  "branches.is_builtin": 0,
  "build_artifacts.format": "zip",
  "builds.distribution": "developer-id",
  "builds.metadata_json": "{}",
  "builds.platform": "macos",
  "channels.branch_mapping_json": null,
  "device_registration_requests.consumed_at": null,
  "device_registration_requests.consumed_device_id": null,
  "env_var_descriptions.scope": "project",
  "env_vars.current_revision_id": null,
  "env_vars.environment": "production",
  "env_vars.key": "VICTIM_KEY",
  "env_vars.scope": "project",
  "invitation.role": "member",
  "invitation.status": "pending",
  "org_env_vault_key_wraps.recipient_kind": "recovery",
  "org_vaults.env_rotation_pending": 0,
  "org_vaults.rotation_pending": 0,
  "org_credential_binding.resource_type": "googleServiceAccountKey",
  "project_member.principal_type": "robot",
  "robot_account.revoked_at": null,
  "robot_account.user_encryption_key_id": null,
  "submissions.archive_source": "build",
  "updates.certificate_chain": null,
  "updates.directive_body": null,
  "updates.is_embedded": 0,
  "updates.is_rollback": 0,
  "updates.manifest_body": null,
  "updates.metadata_json": "{}",
  "updates.signature": null,
  "user_encryption_keys.kind": "recovery",
  "user_encryption_keys.revoked_at": null,
  "user_encryption_keys.user_id": null,
  "webhooks.events": "[]",
};

type Ids = Record<string, string>;

/** One row in every table, its free text tagged and its foreign keys inside the tenant. */
const seedTenant = async (ids: Ids) => {
  const statements: D1PreparedStatement[] = [];
  for (const table of TABLES) {
    const [columns, keys, definition] = await env.DB.batch<Record<string, string>>([
      env.DB.prepare(`PRAGMA table_info("${table}")`),
      env.DB.prepare(`PRAGMA foreign_key_list("${table}")`),
      env.DB.prepare(`SELECT "sql" FROM "sqlite_master" WHERE "name" = ?`).bind(table),
    ]);
    const parents = new Map(keys?.results.map((key) => [key["from"], key["table"]]));
    const choices = new Map(
      [
        ...(definition?.results[0]?.["sql"] ?? "").matchAll(
          /"(?<column>\w+)"\s+IN\s*\(\s*'(?<choice>[^']+)'/gu,
        ),
      ].map(({ groups }) => [groups?.["column"], groups?.["choice"]]),
    );
    const cell = (name: string, type: string): string | number | null => {
      const fixed = CELLS[`${table}.${name}`];
      const parent = parents.get(name);
      if (fixed !== undefined) {
        return fixed;
      }
      if (name === "id") {
        ids[table] = crypto.randomUUID();
        return ids[table];
      }
      if (parent !== undefined) {
        return ids[parent] ?? null;
      }
      if (name === "hash") {
        ids[table] = `${TAG}-${crypto.randomUUID()}`;
        return ids[table];
      }
      if (name === "public_key") {
        return `age1${crypto.randomUUID()}`;
      }
      if (name === "group_id") {
        ids["group"] = crypto.randomUUID();
        return ids["group"];
      }
      const linked = {
        env_var_id: "env_vars",
        invitation_id: "invitation",
        principal_id: "robot_account",
        recipient_id: "user_encryption_keys",
        resource_id: table.startsWith("org_") ? "google_service_account_keys" : "apple_teams",
      }[name];
      if (linked !== undefined) {
        return ids[linked] ?? null;
      }
      if (name.endsWith("user_id")) {
        return ids["user"] ?? null;
      }
      if (type.includes("INTEGER")) {
        return name.startsWith("is_") ? 0 : 1;
      }
      if (/_at$|_since$|^valid_/u.test(name)) {
        return "2099-01-01T00:00:00.000Z";
      }
      return (
        choices.get(name) ?? `${TAG}-${table}-${name}-${ids["organization"] ?? ""}`.toLowerCase()
      );
    };
    const row = (columns?.results ?? []).map(
      ({ name = "", type = "" }) => [name, cell(name, type)] as const,
    );
    statements.push(
      env.DB.prepare(
        `INSERT INTO "${table}" (${row.map(([name]) => `"${name}"`).join(", ")}) VALUES (${row.map(() => "?").join(", ")})`,
      ).bind(...row.map(([, value]) => value)),
    );
  }
  await env.DB.batch([
    ...statements,
    env.DB.prepare(`UPDATE "env_vars" SET "current_revision_id" = ? WHERE "id" = ?`).bind(
      ids["env_var_revisions"],
      ids["env_vars"],
    ),
  ]);
};

/** Which table the id in a path or a field names. */
const OF_PATH: readonly (readonly [prefix: string, table: string])[] = [
  ["/api/projects", "projects"],
  ["/api/branches", "branches"],
  ["/api/channels", "channels"],
  ["/api/updates", "updates"],
  ["/api/builds", "builds"],
  ["/api/desktop-releases", "desktop_releases"],
  ["/api/devices", "devices"],
  ["/api/submissions", "submissions"],
  ["/api/webhooks", "webhooks"],
  ["/api/robot-accounts", "robot_account"],
  ["/api/env-vars", "env_vars"],
  ["/api/invitations", "invitation"],
  ["/api/members", "member"],
  ["/api/apple/distribution-certificates", "apple_distribution_certificates"],
  ["/api/apple/provisioning-profiles", "apple_provisioning_profiles"],
  ["/api/apple/push-certificates", "apple_push_certificates"],
  ["/api/apple/push-keys", "apple_push_keys"],
  ["/api/apple/pay-certificates", "apple_pay_certificates"],
  ["/api/apple/pass-type-certificates", "apple_pass_type_certificates"],
  ["/api/apple/asc-api-keys", "asc_api_keys"],
  ["/api/apple-teams", "apple_teams"],
  ["/api/google", "google_service_account_keys"],
  ["/api/android/upload-keystores", "android_upload_keystores"],
  ["/api/android-application-identifiers", "android_application_identifiers"],
  ["/api/android-build-credentials", "android_build_credentials"],
  ["/api/ios-app-metadata", "ios_app_metadata"],
  ["/api/ios-bundle-configurations", "ios_bundle_configurations"],
];
const OF_FIELD: Readonly<Record<string, string>> = {
  androidApplicationIdentifierId: "android_application_identifiers",
  androidUploadKeystoreId: "android_upload_keystores",
  appleDistributionCertificateId: "apple_distribution_certificates",
  appleProvisioningProfileId: "apple_provisioning_profiles",
  applePushKeyId: "apple_push_keys",
  appleTeamId: "apple_teams",
  applicationIdentifierId: "android_application_identifiers",
  ascApiKeyId: "asc_api_keys",
  branchId: "branches",
  buildId: "builds",
  credentialId: "apple_push_keys",
  destinationBranchId: "branches",
  googleServiceAccountKeyForFcmV1Id: "google_service_account_keys",
  googleServiceAccountKeyForSubmissionsId: "google_service_account_keys",
  groupId: "group",
  hash: "assets",
  keyId: "user_encryption_keys",
  newBranchId: "branches",
  principalId: "robot_account",
  projectId: "projects",
  recipientId: "user_encryption_keys",
  resourceId: "apple_teams",
  sourceGroupId: "group",
  toRevisionId: "env_var_revisions",
  userEncryptionKeyId: "user_encryption_keys",
};
/** Values for fields with a format of their own. */
const VALUES: Readonly<Record<string, unknown>> = {
  appleTeamIdentifier: "AAAAAAAAAA",
  bundleIdentifier: "com.example.sweep",
  deltaFrom: "1",
  edSignature: btoa("x".repeat(64)),
  environment: "production",
  fingerprint: "SHA256:sweep",
  fromVersion: 1,
  identifier: "ab".repeat(20),
  isLaunch: true,
  key: "SWEEPKEY01",
  packageName: "com.example.sweep",
  platform: "ios",
  publicKey: "age1sweep",
  recipientKind: "recovery",
  runtimeVersion: "1.0.0",
  scope: "project",
  sha256: "a".repeat(64),
  sha512: btoa("x".repeat(64)),
  url: "https://example.com/hook",
  vaultVersion: 1,
};

interface Schema {
  readonly $ref?: string;
  readonly anyOf?: readonly Schema[];
  readonly allOf?: readonly Schema[];
  readonly const?: unknown;
  readonly enum?: readonly unknown[];
  readonly items?: Schema;
  readonly minimum?: number;
  readonly properties?: Readonly<Record<string, Schema>>;
  readonly required?: readonly string[];
  readonly type?: string;
}
interface Operation {
  readonly parameters?: readonly {
    readonly in: string;
    readonly name: string;
    readonly required?: boolean;
    readonly schema: Schema;
  }[];
  readonly requestBody?: {
    readonly content: Readonly<Record<string, { readonly schema: Schema }>>;
  };
}

const spec = OpenApi.fromApi(ManagementApi) as unknown as {
  readonly components: { readonly schemas: Readonly<Record<string, Schema>> };
  readonly paths: Readonly<Record<string, Readonly<Record<string, Operation>>>>;
};

const plainValue = ({ minimum, type }: Schema) => {
  if (type === "integer" || type === "number") {
    return Math.max(minimum ?? 1, 1);
  }
  return type === "boolean" ? true : "sweep";
};

/** A value for `schema` that names the victim wherever a field takes an id. */
const valueOf = (schema: Schema, field: string, ids: Ids, full: boolean): unknown => {
  if (schema.$ref !== undefined) {
    const target = spec.components.schemas[schema.$ref.split("/").at(-1) ?? ""];
    return valueOf(target ?? {}, field, ids, full);
  }
  const id = ids[OF_FIELD[field] ?? ""];
  if (id !== undefined) {
    return id;
  }
  if (field in VALUES && (schema.enum?.includes(VALUES[field]) ?? true)) {
    return VALUES[field];
  }
  if (schema.const !== undefined || schema.enum !== undefined) {
    return schema.const ?? schema.enum?.[0];
  }
  const [alternative] = schema.anyOf?.filter((option) => option.type !== "null") ?? [];
  if (alternative !== undefined) {
    return valueOf(alternative, field, ids, full);
  }
  if (schema.properties !== undefined) {
    return Object.fromEntries(
      Object.entries(schema.properties)
        .filter(([name]) => full || schema.required?.includes(name))
        .map(([name, property]) => [name, valueOf(property, name, ids, full)]),
    );
  }
  return schema.type === "array"
    ? [valueOf(schema.items ?? {}, field.replace(/s$/u, ""), ids, full)]
    : plainValue(schema);
};

interface Victim {
  readonly organizationId: string;
  readonly ids: Ids;
}

/** Every row that names the tenant or something of theirs. */
const snapshot = async ({ ids, organizationId }: Victim) => {
  const results = await env.DB.batch(
    [...TABLES, "projects", "organization", "member"].map((table) =>
      env.DB.prepare(`SELECT * FROM "${table}"`),
    ),
  );
  const names = [organizationId, ...Object.values(ids)];
  return results
    .flatMap(({ results: rows }) => rows.map((row) => JSON.stringify(row)))
    .filter((row) => names.some((name) => row.includes(name)));
};

interface Call {
  readonly method: string;
  readonly operation: Operation;
  readonly template: string;
}

// Analytics asks Cloudflare's API; the admin and me groups have no tenant; an
// asset is stored once for all, under the hash of its content.
const calls: readonly Call[] = Object.entries(spec.paths)
  .filter(([template]) => !/^\/api\/(?:analytics|admin|me)\b|\/finalize$/u.test(template))
  .flatMap(([template, methods]) =>
    Object.entries(methods).map(([method, operation]) => ({ method, operation, template })),
  );

/** The request of a call that names `ids`, with the optional fields of its body if `full`. */
const requestOf = ({ operation, template }: Call, ids: Ids, full: boolean) => {
  const own = OF_PATH.find(([prefix]) => template.startsWith(prefix))?.[1];
  let path = template;
  const query = new URLSearchParams();
  for (const parameter of operation.parameters ?? []) {
    const { name, schema } = parameter;
    const value = String(
      (name === "id" ? ids[own ?? ""] : undefined) ?? valueOf(schema, name, ids, false),
    );
    if (parameter.in === "path") {
      path = path.replace(`{${name}}`, encodeURIComponent(value));
    } else if (parameter.in === "query" && (parameter.required || name in OF_FIELD)) {
      query.set(name, value);
    }
  }
  const schema = operation.requestBody?.content["application/json"]?.schema;
  return {
    url: query.size === 0 ? path : `${path}?${query.toString()}`,
    body: schema === undefined ? {} : valueOf(schema, "", ids, full),
  };
};

const send = async (
  { method }: Call,
  { body, url }: ReturnType<typeof requestOf>,
  actor: { readonly cookie: string },
) => {
  switch (method) {
    case "get": {
      return get(url, actor);
    }
    case "delete": {
      return del(url, actor);
    }
    case "patch": {
      return patch(url, body, actor);
    }
    case "put": {
      return put(url, body, actor);
    }
    default: {
      return post(url, body, actor);
    }
  }
};

/**
 * Call every endpoint as `actor` with `ids`, by default those of `victim`; which
 * calls answered with something of the victim's, and which changed a row of theirs.
 */
const sweep = async (actor: { readonly cookie: string }, victim: Victim, ids: Ids = victim.ids) => {
  const { organizationId } = victim;
  let before = await snapshot(victim);
  expect(before.length).toBeGreaterThanOrEqual(TABLES.length);
  const statuses: Record<string, number> = {};
  const read: string[] = [];
  const changed: string[] = [];
  // Deletes last and backwards: a project goes after everything in it.
  const ordered = [
    ...calls.filter(({ method }) => method !== "delete"),
    ...calls.filter(({ method }) => method === "delete").toReversed(),
  ];
  for (const call of ordered) {
    const name = `${call.method} ${call.template}`;
    for (const full of [false, true]) {
      const request = requestOf(call, ids, full);
      const response = await send(call, request, actor);
      const text = await response.text();
      const sent = JSON.stringify(request);
      statuses[`${name} ${String(full)}`] = response.status;
      if (
        text.toLowerCase().includes(organizationId.toLowerCase()) ||
        Object.values(victim.ids).some((id) => text.includes(id) && !sent.includes(id))
      ) {
        read.push(name);
      }
      const after = await snapshot(victim);
      if (after.join("\n") !== before.join("\n")) {
        changed.push(name);
        before = after;
      }
    }
  }
  // Refused for who asks, not for a malformed body.
  const judged = Object.values(statuses).filter((status) => status !== 400).length;
  expect(judged / Object.keys(statuses).length).toBeGreaterThan(0.85);
  return { changed: [...new Set(changed)], read: [...new Set(read)] };
};

/**
 * Name one thing of `foreign` at a time beside the caller's own ids, then an id
 * nobody has in its place; the calls that answered the two differently.
 */
const tellApart = async (actor: { readonly cookie: string }, own: Ids, foreign: Ids) => {
  const tables = new Set([...OF_PATH.map(([, table]) => table), ...Object.values(OF_FIELD)]);
  const different: string[] = [];
  let compared = 0;
  for (const call of calls) {
    const plain = JSON.stringify(requestOf(call, own, false));
    for (const table of tables) {
      const answer = async (id: string) => {
        const request = requestOf(call, { ...own, [table]: id }, false);
        const response = await send(call, request, actor);
        const text = await response.text();
        return `${response.status} ${text.replaceAll(id, "<id>")}`;
      };
      const id = foreign[table] ?? "";
      if (JSON.stringify(requestOf(call, { ...own, [table]: id }, false)) !== plain) {
        const [theirs, nobodys] = [await answer(id), await answer(crypto.randomUUID())];
        compared += 1;
        if (theirs !== nobodys) {
          different.push(`${call.method} ${call.template} ${table}: ${theirs} | ${nobodys}`);
        }
      }
    }
  }
  expect(compared).toBeGreaterThan(calls.length / 2);
  return different;
};

const seededOrg = async (slug: string) => {
  const org = await createOrg(slug);
  const member = await env.DB.prepare(
    `SELECT "id", "user_id" FROM "member" WHERE "organization_id" = ?`,
  )
    .bind(org.organizationId)
    .first<{ id: string; user_id: string }>();
  const ids: Ids = {
    organization: org.organizationId,
    projects: await org.createProject("sweep"),
    member: member?.id ?? "",
    user: member?.user_id ?? "",
  };
  await seedTenant(ids);
  return { ...org, ids };
};

/** Writes of env values ask a browser session for a fresh passkey check. */
const stepUp = async (owner: { readonly cookie: string }, ids: Ids) => {
  const checked = await get("/api/auth/get-session", owner);
  const { session } = await checked.json<{ session: { id: string } }>();
  await env.DB.prepare(
    `INSERT INTO "passkey_step_up" ("session_id", "user_id", "verified_at") VALUES (?, ?, ?)`,
  )
    .bind(session.id, ids["user"], new Date().toISOString())
    .run();
};

describe("every endpoint, with somebody else's ids", () => {
  it("the owner of another organization reads and changes nothing", async () => {
    const victim = await seededOrg("sweep-victim");
    const { owner } = await seededOrg("sweep-attacker");
    const { changed, read } = await sweep(owner, victim);
    expect(changed).toStrictEqual([]);
    expect(read).toStrictEqual([]);
  }, 120_000);

  it("answers for an id of another organization as for an id nobody has", async () => {
    const theirs = await seededOrg("sweep-named");
    const { ids, owner } = await seededOrg("sweep-prober");
    await stepUp(owner, ids);
    await expect(tellApart(owner, ids, theirs.ids)).resolves.toStrictEqual([]);
  }, 120_000);

  it("a reporter changes nothing in their project", async () => {
    const org = await seededOrg("sweep-reporter");
    const reporter = await org.join("reader", {
      role: "reporter",
      projectId: org.ids["projects"] ?? "",
    });
    const { changed } = await sweep(reporter, org);
    expect(changed).toStrictEqual([]);
  }, 120_000);

  it("an owner who uses their own ids touches no row of the neighbour", async () => {
    const neighbour = await seededOrg("sweep-neighbour");
    const { ids, owner } = await seededOrg("sweep-self");
    await stepUp(owner, ids);
    const { changed, read } = await sweep(owner, neighbour, ids);
    expect(changed).toStrictEqual([]);
    expect(read).toStrictEqual([]);
  }, 120_000);
});
