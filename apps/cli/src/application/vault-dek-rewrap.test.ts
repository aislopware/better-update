import {
  generateDek,
  generateIdentity,
  generateVaultKey,
  wrapDek,
  wrapVaultKey,
} from "@better-update/credentials-crypto";
import { toBase64 } from "@better-update/encoding";
import { it } from "@effect/vitest";
import { Effect } from "effect";

import type { OrgVault } from "@better-update/api";
import type { VaultKind } from "@better-update/credentials-crypto";

import { testCommandServices } from "../lib/test-vault";
import { rotateEnvVault } from "./env-vault-rotation";
import { rotateVaultTo } from "./vault-rotation";

import type { ApiClient } from "../services/api-client";

const VERSION = 3;

interface Stored {
  readonly type?: string;
  readonly id: string;
  readonly version: number;
  /** Sealed with a key other than the vault's. */
  readonly unreadable?: boolean;
}

const variable = (key: string, overrides: object = {}) => ({
  id: `var-${key}`,
  key,
  projectId: "project-1",
  scope: "project",
  environment: "production",
  currentRevisionId: `${key}-current`,
  revisionCount: 1,
  ...overrides,
});

/** Rotate a vault that stores these secrets; returns the failure message, if any. */
const rotate = (
  vaultKind: VaultKind,
  stored: readonly Stored[],
  options: {
    /** What this device opens; version 3 unless given. */
    readonly version?: number;
    /** The vault as the server has it once a secret did not open; unchanged unless given. */
    readonly serverNow?: Partial<
      Pick<OrgVault, "vaultVersion" | "envVaultVersion" | "envVaultCutoverAt">
    >;
    readonly items?: readonly ReturnType<typeof variable>[];
    readonly revisions?: Readonly<Record<string, readonly string[]>>;
    readonly broken?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const version = options.version ?? VERSION;
    const identity = yield* Effect.promise(async () => generateIdentity());
    const vaultKey = generateVaultKey();
    const wrappedKey = toBase64(
      yield* Effect.promise(async () => wrapVaultKey({ vaultKey, recipient: identity.publicKey })),
    );
    const deks = stored.map(({ type, id, version: sealedAt, unreadable }) => ({
      credentialType: type,
      credentialId: id,
      vaultVersion: sealedAt,
      wrappedDek: toBase64(
        wrapDek({
          dek: generateDek(),
          vaultKey: unreadable ? generateVaultKey() : vaultKey,
          binding: { orgId: "org-1", credentialId: id, vaultVersion: sealedAt, vaultKind },
        }),
      ),
    }));
    const submitted: unknown[] = [];
    const submit = ({ payload }: { readonly payload: { readonly fromVersion: number } }) =>
      Effect.sync(() => {
        submitted.push(payload);
        return { vaultVersion: payload.fromVersion + 1, envVaultVersion: payload.fromVersion + 1 };
      });
    const lookups: string[] = [];
    // The other vault's version differs, so reading the wrong one shows.
    const atStart = {
      vaultVersion: vaultKind === "credentials" ? version : version + 10,
      envVaultVersion: vaultKind === "env" ? version : version + 10,
      envVaultCutoverAt: vaultKind === "env" ? "2026-01-01T00:00:00Z" : null,
    };
    let rowsRead = false;
    const listDeks = Effect.sync(() => {
      rowsRead = true;
      return { ...atStart, deks };
    });
    const api = {
      me: { get: () => Effect.succeed({ activeOrganization: { id: "org-1" } }) },
      userEncryptionKeys: {
        list: () => Effect.succeed({ items: [{ id: "key-1", publicKey: identity.publicKey }] }),
      },
      accountKeys: { list: () => Effect.succeed({ items: [] }) },
      orgVault: {
        get: () => Effect.sync(() => (rowsRead ? { ...atStart, ...options.serverNow } : atStart)),
        getWrap: () => Effect.succeed({ vaultVersion: version, wrappedKey }),
        listCredentialDeks: () => listDeks,
        rotate: submit,
      },
      envVault: {
        getWrap: () => Effect.succeed({ envVaultVersion: version, wrappedKey }),
        listWraps: () => Effect.succeed({ envVaultVersion: version, recipients: [] }),
        listCredentialDeks: () => listDeks,
        rotate: submit,
      },
      "env-vars": {
        list: ({ query }: { readonly query: { readonly scope: string } }) =>
          options.broken
            ? Effect.fail(new Error("offline"))
            : Effect.succeed({
                // Like the server, `all` leaves out a global that a project overrides.
                items: (options.items ?? []).filter((item) =>
                  query.scope === "global"
                    ? item.scope === "global"
                    : item.scope === "project" || item.key !== "SHARED",
                ),
              }),
        revisions: ({ params }: { readonly params: { readonly id: string } }) =>
          Effect.sync(() => {
            lookups.push(params.id);
            return { items: (options.revisions?.[params.id] ?? []).map((id) => ({ id })) };
          }),
      },
    } as unknown as ApiClient;
    const outcome = yield* (
      vaultKind === "env"
        ? rotateEnvVault(api)
        : rotateVaultTo({
            api,
            recipients: [{ userEncryptionKeyId: "key-1", publicKey: identity.publicKey }],
          })
    ).pipe(
      Effect.as(""),
      Effect.catchTag("IdentityError", (error) => Effect.succeed(error.message)),
      Effect.provide(
        testCommandServices({ projectRoot: "/", api, privateKey: identity.privateKey }),
      ),
    );
    return { message: outcome, submitted, lookups };
  });

describe("a rotation that meets a secret it cannot open", () => {
  it.effect("names the one credential to delete, and submits nothing", () =>
    Effect.gen(function* () {
      const { message, submitted } = yield* rotate("credentials", [
        { type: "applePushKey", id: "good", version: VERSION },
        { type: "ascApiKey", id: "stale", version: 1, unreadable: true },
      ]);
      expect(message).toContain("1 stored secret(s)");
      expect(message).toContain(
        "vault version 1: better-update credentials delete stale --platform ios --type asc-api-key",
      );
      expect(message).not.toContain("good");
      expect(message).not.toContain("another device");
      expect(submitted).toStrictEqual([]);
    }),
  );

  it.effect("names all of them at once, env values of a shared vault included", () =>
    Effect.gen(function* () {
      const { message } = yield* rotate(
        "credentials",
        [
          { type: "appleDistributionCertificate", id: "cert", version: 2, unreadable: true },
          { type: "androidUploadKeystore", id: "store", version: 1, unreadable: true },
          { type: "envVarValue", id: "API_URL-current", version: 2, unreadable: true },
        ],
        { items: [variable("API_URL")] },
      );
      expect(message).toContain("3 stored secret(s)");
      expect(message).toContain("delete cert --platform ios --type distribution-certificate");
      expect(message).toContain("delete store --platform android --type keystore");
      expect(message).toContain("better-update env delete API_URL --environment production");
    }),
  );

  it.effect.each(["credentials", "env"] as const)(
    "asks for another run when another device rotated the %s vault meanwhile",
    (kind) =>
      Effect.gen(function* () {
        const { message } = yield* rotate(
          kind,
          // One row read before that rotation, one after it.
          [
            { type: "applePushKey", id: "before", version: VERSION - 1, unreadable: true },
            { type: "applePushKey", id: "moved", version: VERSION + 1, unreadable: true },
          ],
          {
            serverNow:
              kind === "env" ? { envVaultVersion: VERSION + 1 } : { vaultVersion: VERSION + 1 },
          },
        );
        expect(message).toContain(`Another device changed the ${kind} vault`);
        expect(message).toContain("Run the command again.");
        expect(message).not.toContain("delete");
      }),
  );

  it.effect("asks for another run when the env values moved to their own vault meanwhile", () =>
    Effect.gen(function* () {
      const { message } = yield* rotate(
        "credentials",
        [{ type: "envVarValue", id: "API_URL-current", version: 1, unreadable: true }],
        {
          items: [variable("API_URL")],
          serverNow: { envVaultVersion: 1, envVaultCutoverAt: "2026-01-01T00:00:00Z" },
        },
      );
      expect(message).toContain("Another device changed the credentials vault");
      expect(message).not.toContain("delete");
    }),
  );

  it.effect("names an env value with a higher version than the env vault, and the rest", () =>
    Effect.gen(function* () {
      const { message, submitted } = yield* rotate(
        "env",
        [
          { id: "API_URL-current", version: 5, unreadable: true },
          { id: "TOKEN-current", version: 1, unreadable: true },
          { id: "FINE-current", version: 1 },
        ],
        { version: 1, items: [variable("API_URL"), variable("TOKEN"), variable("FINE")] },
      );
      expect(message).toContain("Cannot rotate the env vault: 2 stored secret(s)");
      expect(message).toContain("better-update env delete API_URL --environment production");
      expect(message).toContain("better-update env delete TOKEN --environment production");
      expect(message).not.toContain("FINE");
      expect(message).not.toContain("Another device changed");
      expect(submitted).toStrictEqual([]);
    }),
  );

  it.effect("asks to try another device before deleting what should open", () =>
    Effect.gen(function* () {
      const { message } = yield* rotate("credentials", [
        { type: "applePushKey", id: "odd", version: VERSION, unreadable: true },
      ]);
      expect(message).toContain("credentials delete odd");
      expect(message).toContain("on another device with vault access before you delete");
    }),
  );

  it.effect("names the variables behind env values, current or earlier, of any scope", () =>
    Effect.gen(function* () {
      const { message, lookups } = yield* rotate(
        "env",
        [
          { id: "API_URL-current", version: 2, unreadable: true },
          { id: "TOKEN-old", version: 1, unreadable: true },
          { id: "SHARED-current", version: 2, unreadable: true },
          { id: "FINE-current", version: VERSION },
        ],
        {
          items: [
            variable("API_URL"),
            variable("TOKEN", { environment: "preview", revisionCount: 2 }),
            variable("SHARED", { projectId: null, scope: "global" }),
            variable("FINE"),
          ],
          revisions: { "var-TOKEN": ["TOKEN-current", "TOKEN-old"] },
        },
      );
      expect(message).toContain("Cannot rotate the env vault: 3 stored secret(s)");
      expect(message).toContain(
        "in a directory linked to project project-1: better-update env delete API_URL --environment production",
      );
      expect(message).toContain("better-update env delete TOKEN --environment preview");
      expect(message).toContain("SHARED (production, global)");
      expect(message).not.toContain("FINE");
      expect(message).not.toContain("could not be looked up");
      expect(lookups).toStrictEqual(["var-TOKEN"]);
    }),
  );

  it.effect("points to the history when the variables cannot be listed", () =>
    Effect.gen(function* () {
      const { message } = yield* rotate(
        "env",
        [{ id: "API_URL-current", version: 2, unreadable: true }],
        { broken: true },
      );
      expect(message).toContain("1 environment variable value(s) whose variable could not be");
      expect(message).toContain("env history <KEY>` shows vault version 2");
    }),
  );
});
