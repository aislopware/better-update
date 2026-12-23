import { env } from "cloudflare:workers";

import {
  ENV_VAULT_ROTATION_PENDING_MESSAGE,
  VAULT_ROTATION_PENDING_MESSAGE,
} from "../../src/application/assert-vault-rotation";
import { WEB_ENV_STEP_UP_REQUIRED_MESSAGE } from "../../src/application/assert-web-env-step-up";
import { credentialEnvelope } from "../helpers/credential-envelope";
import { setupE2EWorker } from "../helpers/e2e-worker-pool";

import type { JsonResponse } from "../helpers/e2e-worker-pool";

const { del, get, parseCookies, patch, post } = setupE2EWorker();

const PASSWORD = "SecureP@ss123";

const signUpWithOrg = async (name: string) => {
  const signUp = await post("/api/auth/sign-up/email", {
    name,
    email: `${name}@example.com`,
    password: PASSWORD,
  });
  expect(signUp.status).toBe(200);
  const signedUp = parseCookies(signUp);
  const org = await post(
    "/api/auth/organization/create",
    { name, slug: name },
    { cookie: signedUp },
  );
  expect(org.status).toBe(200);
  const { id: organizationId } = await org.json<{ id: string }>();
  const inOrg = parseCookies(org) || signedUp;
  const active = await post(
    "/api/auth/organization/set-active",
    { organizationId },
    { cookie: inOrg },
  );
  expect(active.status).toBe(200);
  return { cookie: parseCookies(active) || inOrg, organizationId };
};

// The passkey plugin is off in this env, so write the record a passkey check leaves.
const recordStepUp = async (cookie: string, verifiedAt = new Date()) => {
  const response = await get("/api/auth/get-session", { cookie });
  const { session, user } = await response.json();
  await env.DB.prepare(
    `INSERT OR REPLACE INTO "passkey_step_up" ("session_id", "user_id", "verified_at") VALUES (?, ?, ?)`,
  )
    .bind(session.id, user.id, verifiedAt.toISOString())
    .run();
};

/** One global variable with one revision, put straight into D1: creating it needs the step-up. */
const storeVariable = async (organizationId: string) => {
  const envVarId = crypto.randomUUID();
  const revisionId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO "env_vars" ("id", "organization_id", "scope", "environment", "key", "visibility", "current_revision_id")
       VALUES (?, ?, 'global', 'production', 'STORED_KEY', 'sensitive', ?)`,
    ).bind(envVarId, organizationId, revisionId),
    env.DB.prepare(
      `INSERT INTO "env_var_revisions" ("id", "env_var_id", "organization_id", "revision_number", "value_ciphertext", "wrapped_dek", "vault_version")
       VALUES (?, ?, ?, 1, 'ct', 'dek', 1)`,
    ).bind(revisionId, envVarId, organizationId),
  ]);
  return { envVarId, revisionId };
};

const expectRefused = async (response: JsonResponse, status: number, message: string) => {
  const body = await response.json();
  expect({ status: response.status, message: body.message }).toStrictEqual({ status, message });
};

describe("Passkey step-up for environment variables in a browser session", () => {
  let cookie: string;
  let envVarId: string;
  let revisionId: string;

  beforeAll(async () => {
    const owner = await signUpWithOrg("env-step-up");
    ({ cookie } = owner);
    ({ envVarId, revisionId } = await storeVariable(owner.organizationId));
  });

  const newValue = (key: string) => ({
    environment: "production",
    key,
    visibility: "sensitive",
    value: credentialEnvelope(),
  });

  // Each body is valid, so only the missing step-up can refuse the request.
  const gated: readonly { name: string; send: () => Promise<JsonResponse> }[] = [
    {
      name: "create",
      send: async () =>
        post("/api/env-vars", { scope: "global", ...newValue("NEW_KEY") }, { cookie }),
    },
    {
      name: "update",
      send: async () =>
        patch(`/api/env-vars/${envVarId}`, { value: credentialEnvelope() }, { cookie }),
    },
    { name: "delete", send: async () => del(`/api/env-vars/${envVarId}`, { cookie }) },
    {
      name: "roll back",
      send: async () =>
        post(`/api/env-vars/${envVarId}/rollback`, { toRevisionId: revisionId }, { cookie }),
    },
    {
      name: "bulk import",
      send: async () =>
        post(
          "/api/env-vars/bulk-import",
          { scope: "global", entries: [newValue("NEW_KEY")] },
          { cookie },
        ),
    },
    { name: "reveal", send: async () => get(`/api/env-vars/${envVarId}/value`, { cookie }) },
    { name: "read the account key", send: async () => get("/api/account-keys/me", { cookie }) },
    {
      name: "reseal the account key",
      send: async () =>
        patch(
          "/api/account-keys/me",
          {
            escrowCt: "escrow",
            salt: "salt",
            kdfParams: { time: 3, memory: 65_536, parallelism: 1 },
          },
          { cookie },
        ),
    },
  ];

  it.each(gated)("is required to $name", async ({ send }) => {
    await expectRefused(await send(), 403, WEB_ENV_STEP_UP_REQUIRED_MESSAGE);
  });

  it("is not required for a label or a description", async () => {
    const response = await post(
      "/api/env-vars/description",
      { scope: "global", key: "STORED_KEY", label: "Stored" },
      { cookie },
    );
    expect(response.status).toBe(200);
  });

  it("expires", async () => {
    await recordStepUp(cookie, new Date(Date.now() - 24 * 60 * 60 * 1000));
    await expectRefused(
      await get(`/api/env-vars/${envVarId}/value`, { cookie }),
      403,
      WEB_ENV_STEP_UP_REQUIRED_MESSAGE,
    );
  });

  it("opens the same requests once done", async () => {
    await recordStepUp(cookie);
    const revealed = await get(`/api/env-vars/${envVarId}/value`, { cookie });
    expect(revealed.status).toBe(200);
    await expect(revealed.json()).resolves.toMatchObject({
      id: revisionId,
      vaultKind: "credentials",
    });
    const updated = await patch(
      `/api/env-vars/${envVarId}`,
      { value: credentialEnvelope() },
      { cookie },
    );
    expect(updated.status).toBe(200);
  });
});

describe("Revealing a value while a vault waits for its rotation", () => {
  let cookie: string;
  let organizationId: string;
  let envVarId: string;

  beforeAll(async () => {
    ({ cookie, organizationId } = await signUpWithOrg("env-pending"));
    ({ envVarId } = await storeVariable(organizationId));
    await recordStepUp(cookie);
  });

  const setVault = async (vault: {
    readonly cutoverAt: string | null;
    readonly rotationPending: boolean;
    readonly envRotationPending: boolean;
  }) => {
    await env.DB.prepare(
      `INSERT OR REPLACE INTO "org_vaults" ("organization_id", "env_vault_cutover_at", "rotation_pending", "env_rotation_pending") VALUES (?, ?, ?, ?)`,
    )
      .bind(
        organizationId,
        vault.cutoverAt,
        Number(vault.rotationPending),
        Number(vault.envRotationPending),
      )
      .run();
  };
  const reveal = async (asCookie = cookie) =>
    get(`/api/env-vars/${envVarId}/value`, { cookie: asCookie });

  it("follows the credentials vault before the cutover", async () => {
    await setVault({ cutoverAt: null, rotationPending: true, envRotationPending: false });
    await expectRefused(await reveal(), 409, VAULT_ROTATION_PENDING_MESSAGE);

    await setVault({ cutoverAt: null, rotationPending: false, envRotationPending: false });
    const revealed = await reveal();
    expect(revealed.status).toBe(200);
  });

  it("follows the env vault after the cutover", async () => {
    const cutoverAt = "2026-01-01T00:00:00.000Z";
    await setVault({ cutoverAt, rotationPending: true, envRotationPending: false });
    const revealed = await reveal();
    expect(revealed.status).toBe(200);
    await expect(revealed.json()).resolves.toMatchObject({ vaultKind: "env" });

    await setVault({ cutoverAt, rotationPending: false, envRotationPending: true });
    await expectRefused(await reveal(), 409, ENV_VAULT_ROTATION_PENDING_MESSAGE);
  });

  it("does not tell another organization that a rotation is pending", async () => {
    const outsider = await signUpWithOrg("env-outsider");
    await recordStepUp(outsider.cookie);
    const response = await reveal(outsider.cookie);
    expect(response.status).toBe(404);
  });
});
