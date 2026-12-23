import path from "node:path";

import { Conflict, Forbidden } from "@better-update/api";
import { toBase64 } from "@better-update/encoding";
import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Result } from "effect";

import { AuthRequiredError } from "../../../lib/exit-codes";
import { makeTestVault, testCommandServices } from "../../../lib/test-vault";
import { runPull } from "./pull";

import type { ApiClient } from "../../../services/api-client";

const PROJECT_A = "project-a";
const PROJECT_B = "project-b";
const IOS_APP = "com.example.app";
const ANDROID_APP = "com.example.app.android";
const DATE = "2026-01-02T03:04:05.000Z";

const base64 = (text: string) => toBase64(new TextEncoder().encode(text));

const boundTo = (...projectIds: readonly string[]) => ({
  boundProjectIds: projectIds,
  boundToAllProjects: false,
});

interface ListItem {
  readonly id: string;
}

/** `list` plus a download that answers with the sealed envelope of the row. */
const store = <Item extends ListItem>(
  items: readonly Item[],
  envelopes: ReadonlyMap<string, object>,
) => {
  const download = ({ params }: { readonly params: { readonly id: string } }) =>
    Effect.succeed({
      ...items.find(({ id }) => id === params.id),
      ...envelopes.get(params.id),
      appleTeamIdentifier: "ABCDE12345",
    });
  return { list: () => Effect.succeed({ items }), download };
};

/** An organization whose rows are listed newest first, as the server does. */
const makeOrg = Effect.gen(function* () {
  const vault = yield* makeTestVault;
  const envelopes = new Map<string, { readonly id: string }>();
  const seal = (type: string, secret: Record<string, unknown>) =>
    vault.seal(type, secret).pipe(
      Effect.tap((envelope) => Effect.sync(() => envelopes.set(envelope.id, envelope))),
      Effect.map(({ id }) => id),
    );

  const certificate = (name: string, appleTeamId: string) =>
    seal("distribution-certificate", { p12Base64: base64(name), p12Password: `pw-${name}` }).pipe(
      Effect.map((id) => ({
        id,
        appleTeamId,
        certificateType: "IOS_DISTRIBUTION",
        serialNumber: `serial-${name}`,
        validUntil: DATE,
      })),
    );
  const pushKey = (name: string, appleTeamId: string) =>
    seal("push-key", { p8Pem: name }).pipe(
      Effect.map((id) => ({ id, appleTeamId, keyId: name, createdAt: DATE })),
    );
  const ascKey = (name: string, appleTeamId: string | null, binding = boundTo(PROJECT_A)) =>
    seal("asc-api-key", { p8Pem: name }).pipe(
      Effect.map((id) => ({
        id,
        ascApiKeyId: id,
        appleTeamId,
        keyId: name,
        issuerId: null,
        name,
        ...binding,
      })),
    );
  const keystore = (name: string, binding: ReturnType<typeof boundTo>) =>
    seal("keystore", {
      keystoreBase64: base64(name),
      keystorePassword: `store-${name}`,
      keyPassword: `key-${name}`,
    }).pipe(
      Effect.map((id) => ({
        id,
        name,
        keyAlias: `alias-${name}`,
        keystoreType: "JKS",
        createdAt: DATE,
        ...binding,
      })),
    );
  const googleKey = (name: string, binding: ReturnType<typeof boundTo>) =>
    seal("google-service-account-key", { json: name }).pipe(
      Effect.map((id) => ({ id, clientEmail: `${name}@example.com`, ...binding })),
    );
  const profile = (
    id: string,
    signer: { readonly id: string; readonly appleTeamId: string },
    distributionType: string,
    bundleIdentifier = IOS_APP,
  ) => ({
    id,
    appleTeamId: signer.appleTeamId,
    appleDistributionCertificateId: signer.id,
    bundleIdentifier,
    distributionType,
    profileName: id,
    profileBase64: base64(id),
  });

  const api = (rows: {
    readonly teams?: readonly ListItem[];
    readonly certificates?: readonly (ListItem & { readonly appleTeamId: string })[];
    readonly profiles?: readonly ReturnType<typeof profile>[];
    readonly pushKeys?: readonly ListItem[];
    readonly ascKeys?: readonly ListItem[];
    readonly configurations?: readonly Record<string, unknown>[];
    readonly keystores?: readonly (ListItem & { readonly keyAlias: string })[];
    readonly googleKeys?: readonly ListItem[];
    readonly groups?: readonly Record<string, unknown>[];
  }) => {
    const ascKeys = store(rows.ascKeys ?? [], envelopes);
    return {
      ...vault.api,
      appleTeams: store(rows.teams ?? [], envelopes),
      appleDistributionCertificates: store(rows.certificates ?? [], envelopes),
      appleProvisioningProfiles: store(rows.profiles ?? [], envelopes),
      applePushKeys: store(rows.pushKeys ?? [], envelopes),
      ascApiKeys: { list: ascKeys.list, getCredentials: ascKeys.download },
      androidUploadKeystores: store(rows.keystores ?? [], envelopes),
      googleServiceAccountKeys: store(rows.googleKeys ?? [], envelopes),
      iosBundleConfigurations: {
        list: () => Effect.succeed({ items: rows.configurations ?? [] }),
      },
      androidApplicationIdentifiers: {
        list: () =>
          Effect.succeed({
            items: rows.groups === undefined ? [] : [{ id: "app-1", packageName: ANDROID_APP }],
          }),
      },
      androidBuildCredentials: { list: () => Effect.succeed({ items: rows.groups ?? [] }) },
      buildCredentials: {
        resolve: ({ payload }: { readonly payload: Record<string, unknown> }) => {
          if (payload["platform"] === "android") {
            const id = String(rows.groups?.[0]?.["androidUploadKeystoreId"]);
            const row = rows.keystores?.find((item) => item.id === id);
            return Effect.succeed({
              platform: "android",
              keystore: { ...envelopes.get(id), id, keyAlias: row?.keyAlias },
            });
          }
          const config = rows.configurations?.find(
            (item) => item["distributionType"] === payload["distributionType"],
          );
          const certificateId = String(config?.["appleDistributionCertificateId"]);
          return Effect.succeed({
            platform: "ios",
            distributionCertificate: envelopes.get(certificateId),
            provisioningProfile: {
              mobileprovisionBase64: base64(String(config?.["appleProvisioningProfileId"])),
            },
            context: {
              ascApiKeyId: "the-newest-of-the-team",
              distributionCertificateId: certificateId,
              appleTeamId: config?.["appleTeamId"],
            },
          });
        },
      },
    };
  };
  return {
    api,
    certificate,
    pushKey,
    ascKey,
    keystore,
    googleKey,
    profile,
    privateKey: vault.privateKey,
  };
});

type Org = Effect.Success<typeof makeOrg>;

const configuration = (
  profile: ReturnType<Org["profile"]>,
  keys: Record<string, unknown> = {},
) => ({
  id: `config-${profile.id}`,
  projectId: PROJECT_A,
  bundleIdentifier: IOS_APP,
  distributionType: profile.distributionType,
  appleTeamId: profile.appleTeamId,
  appleDistributionCertificateId: profile.appleDistributionCertificateId,
  appleProvisioningProfileId: profile.id,
  applePushKeyId: null,
  ascApiKeyId: null,
  ...keys,
});

const EXPO = {
  name: "Example",
  slug: "example",
  extra: { betterUpdate: { projectId: PROJECT_A } },
  ios: { bundleIdentifier: IOS_APP },
  android: { package: ANDROID_APP },
};

const EAS = {
  build: { production: { distribution: "store" }, preview: { distribution: "internal" } },
};

interface PullOptions {
  readonly platform?: "all" | "android" | "ios";
  readonly profile?: string;
  readonly keysDir?: string;
  readonly expo?: Record<string, unknown>;
  /** The files of a project that is not an Expo one. */
  readonly files?: Readonly<Record<string, string>>;
  readonly existing?: unknown;
}

/** Run a pull in a project directory; its outcome and what it left on disk. */
const pull = (org: Org, api: unknown, options: PullOptions = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    const file = (name: string) => path.join(root, name);
    const files = options.files ?? {
      "app.json": JSON.stringify({ expo: options.expo ?? EXPO }),
      "package.json": JSON.stringify({ name: "example" }),
      "eas.json": JSON.stringify(EAS),
    };
    yield* Effect.forEach(Object.entries(files), ([name, content]) =>
      fs
        .makeDirectory(path.dirname(file(name)), { recursive: true })
        .pipe(Effect.andThen(fs.writeFileString(file(name), content))),
    );
    if (options.existing !== undefined) {
      yield* fs.writeFileString(file("credentials.json"), JSON.stringify(options.existing), {
        mode: 0o644,
      });
    }
    const result = yield* runPull({
      platform: options.platform ?? "all",
      profile: options.profile,
      keysDir: options.keysDir ?? "credentials",
      skipGitignore: false,
    }).pipe(
      Effect.provide(
        testCommandServices({
          projectRoot: root,
          api: api as ApiClient,
          privateKey: org.privateKey,
        }),
      ),
      Effect.result,
    );
    const names = yield* fs.readDirectory(root, { recursive: true });
    const read = (name: string) =>
      names.includes(name) ? fs.readFileString(file(name)) : Effect.succeed(undefined);
    const json = yield* read("credentials.json");
    const modes = yield* Effect.forEach(
      names.filter((name) => name.startsWith("credentials")),
      (name) => fs.stat(file(name)).pipe(Effect.map(({ mode }) => (mode % 0o1000).toString(8))),
    );
    return {
      result,
      names,
      modes,
      json: json === undefined ? undefined : (JSON.parse(json) as Record<string, any>),
      gitignore: yield* read(".gitignore"),
    };
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const success = <Value>(result: Result.Result<Value, unknown>) => {
  expect(result).not.toHaveProperty("failure");
  return Result.getOrThrow(result);
};

const failure = <Err>(result: Result.Result<unknown, Err>) =>
  Result.getOrThrow(Result.flip(result));

describe(runPull, () => {
  it.effect("signs an app with its own keystore, not the newest of the organization", () =>
    Effect.gen(function* () {
      const org = yield* makeOrg;
      const other = yield* org.keystore("other", boundTo(PROJECT_A, PROJECT_B));
      const own = yield* org.keystore("own", boundTo(PROJECT_A));
      const otherGoogle = yield* org.googleKey("other", boundTo(PROJECT_A));
      const ownGoogle = yield* org.googleKey("own", boundTo(PROJECT_A));
      const api = org.api({
        keystores: [other, own],
        googleKeys: [otherGoogle, ownGoogle],
        groups: [
          {
            name: "Default",
            androidUploadKeystoreId: own.id,
            googleServiceAccountKeyForSubmissionsId: null,
            googleServiceAccountKeyForFcmV1Id: ownGoogle.id,
          },
        ],
      });
      const { result, json } = yield* pull(org, api, { platform: "android" });
      expect(json?.["android"]).toStrictEqual({
        keystore: {
          keystorePath: `credentials/${own.id}.keystore`,
          keystorePassword: "store-own",
          keyAlias: "alias-own",
          keyPassword: "key-own",
        },
        googleServiceAccountKey: { path: `credentials/${ownGoogle.id}-gsa.json` },
      });
      expect(success(result)).toMatchObject({
        pulled: 2,
        warnings: [],
        items: [
          { type: "android:keystore", id: own.id, appId: ANDROID_APP },
          { type: "android:google-service-account-key", id: ownGoogle.id },
        ],
      });
    }),
  );

  it.effect("fails with the candidates when several keystores match, and changes nothing", () =>
    Effect.gen(function* () {
      const org = yield* makeOrg;
      const keystores = [
        yield* org.keystore("first", boundTo()),
        yield* org.keystore("second", boundTo()),
        yield* org.keystore("theirs", boundTo(PROJECT_B)),
      ] as const;
      const existing = { android: { keystore: { keyPassword: "kept" } } };
      const { result, json, names } = yield* pull(org, org.api({ keystores }), {
        platform: "android",
        existing,
      });
      const error = failure(result);
      expect(error._tag).toBe("MissingCredentialsError");
      expect(error.message).toContain(`${keystores[0].id}: first (alias alias-first)`);
      expect(error.message).toContain(keystores[1].id);
      expect(error.message).not.toContain(keystores[2].id);
      expect(error.message).toContain("credentials.json was left unchanged");
      expect(error).toHaveProperty("hint", expect.stringContaining("credentials configure"));
      expect(json).toStrictEqual(existing);
      expect(names.toSorted()).toStrictEqual([
        "app.json",
        "credentials.json",
        "eas.json",
        "package.json",
      ]);
    }),
  );

  it.effect("never takes a keystore that is bound to another project only", () =>
    Effect.gen(function* () {
      const org = yield* makeOrg;
      const keystores = [yield* org.keystore("theirs", boundTo(PROJECT_B))];
      const { result, names } = yield* pull(org, org.api({ keystores }), { platform: "android" });
      expect(success(result)).toMatchObject({ pulled: 0, items: [] });
      expect(names).not.toContain("credentials.json");
    }),
  );

  it.effect("writes both the push key and the App Store Connect key", () =>
    Effect.gen(function* () {
      const org = yield* makeOrg;
      const certificate = yield* org.certificate("store", "team-a");
      const pushKey = yield* org.pushKey("PUSHKEY001", "team-a");
      const ascKey = yield* org.ascKey("ASCKEY0001", "team-a");
      const profile = org.profile("profile-store", certificate, "APP_STORE");
      const api = org.api({
        teams: [{ id: "team-a", ...boundTo(PROJECT_A) }],
        certificates: [yield* org.certificate("newer", "team-a"), certificate],
        profiles: [profile],
        pushKeys: [pushKey],
        ascKeys: [ascKey],
        configurations: [configuration(profile)],
      });
      const { result, json } = yield* pull(org, api, { platform: "ios" });
      expect(json).toStrictEqual({
        ios: {
          provisioningProfilePath: "credentials/profile-store.mobileprovision",
          distributionCertificate: {
            path: `credentials/${certificate.id}.p12`,
            password: "pw-store",
          },
          pushKey: {
            path: `credentials/${pushKey.id}.p8`,
            keyId: "PUSHKEY001",
            teamId: "ABCDE12345",
          },
          ascApiKey: { path: `credentials/${ascKey.id}-asc.p8`, keyId: "ASCKEY0001" },
        },
      });
      expect(success(result)).toMatchObject({
        items: [
          { appId: IOS_APP, distributionType: "APP_STORE", id: certificate.id },
          { id: "profile-store" },
          { id: pushKey.id },
          { id: ascKey.id },
        ],
      });
    }),
  );

  describe("an app configured for the App Store and for ad hoc", () => {
    const setUp = Effect.gen(function* () {
      const org = yield* makeOrg;
      const certificate = yield* org.certificate("shared", "team-a");
      const profiles = [
        org.profile("profile-ad-hoc", certificate, "AD_HOC"),
        org.profile("profile-store", certificate, "APP_STORE"),
      ];
      return {
        org,
        api: org.api({
          teams: [{ id: "team-a", ...boundTo(PROJECT_A) }],
          certificates: [certificate],
          profiles,
          configurations: profiles.map((profile) => configuration(profile)),
        }),
      };
    });

    it.effect("fails without a profile", () =>
      Effect.gen(function* () {
        const { org, api } = yield* setUp;
        const { result, names } = yield* pull(org, api);
        const error = failure(result);
        expect(error.message).toContain("profile profile-ad-hoc");
        expect(error.message).toContain("APP_STORE");
        expect(error).toHaveProperty("hint", expect.stringContaining("--profile"));
        expect(names).not.toContain("credentials.json");
      }),
    );

    it.effect.each([
      { profile: "production", id: "profile-store" },
      { profile: "preview", id: "profile-ad-hoc" },
    ])("pulls $id for --profile $profile", ({ profile, id }) =>
      Effect.gen(function* () {
        const { org, api } = yield* setUp;
        const { json } = yield* pull(org, api, { platform: "ios", profile });
        expect(json?.["ios"].provisioningProfilePath).toBe(`credentials/${id}.mobileprovision`);
      }),
    );
  });

  it.effect(
    "pairs an unconfigured app's profile with its certificate, not a macOS or newer one",
    () =>
      Effect.gen(function* () {
        const org = yield* makeOrg;
        const newest = yield* org.certificate("newest", "team-b");
        const named = yield* org.certificate("named", "team-a");
        const api = org.api({
          teams: [
            { id: "team-a", ...boundTo(PROJECT_A) },
            { id: "team-b", ...boundTo(PROJECT_B) },
          ],
          certificates: [newest, named],
          profiles: [
            org.profile("mac", named, "DEVELOPER_ID"),
            org.profile("theirs", newest, "APP_STORE"),
            org.profile("other-app", named, "APP_STORE", "com.example.other"),
            org.profile("own", named, "APP_STORE"),
          ],
        });
        const { json } = yield* pull(org, api, { platform: "ios" });
        expect(json?.["ios"]).toMatchObject({
          provisioningProfilePath: "credentials/own.mobileprovision",
          distributionCertificate: { password: "pw-named" },
        });
      }),
  );

  it.effect("leaves out push keys it cannot tell apart, with a warning", () =>
    Effect.gen(function* () {
      const org = yield* makeOrg;
      const certificate = yield* org.certificate("store", "team-a");
      const pushKeys = yield* Effect.forEach(["PUSHKEY001", "PUSHKEY002", "PUSHKEY003"], (name) =>
        org.pushKey(name, "team-a"),
      );
      const profile = org.profile("profile-store", certificate, "APP_STORE");
      const api = org.api({
        teams: [{ id: "team-a", ...boundTo() }],
        certificates: [certificate],
        profiles: [profile],
        pushKeys,
      });
      const { result, json } = yield* pull(org, api, { platform: "ios" });
      expect(json?.["ios"]).not.toHaveProperty("pushKey");
      const { items, warnings } = success(result);
      expect(items).toHaveLength(2);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(pushKeys[2]?.id);
      expect(warnings[0]).toContain("Left out the push key");
      const target = `--platform ios --bundle ${IOS_APP} --distribution app-store`;
      expect(warnings[0]).toContain(
        `\`credentials configure ${target} --bind-push-key <id>\`, after \`credentials configure ${target}\`:`,
      );
    }),
  );

  it.effect("names the configuration to bind an App Store Connect key to", () =>
    Effect.gen(function* () {
      const org = yield* makeOrg;
      const certificate = yield* org.certificate("store", "team-a");
      const profile = org.profile("profile-ad-hoc", certificate, "AD_HOC");
      const api = org.api({
        teams: [{ id: "team-a", ...boundTo(PROJECT_A) }],
        certificates: [certificate],
        profiles: [profile],
        ascKeys: [
          yield* org.ascKey("ASCKEY0001", "team-a"),
          yield* org.ascKey("ASCKEY0002", "team-a"),
        ],
        configurations: [configuration(profile)],
      });
      const { result } = yield* pull(org, api, { platform: "ios" });
      expect(success(result).warnings).toStrictEqual([
        expect.stringContaining(
          `\`credentials configure --platform ios --bundle ${IOS_APP} --distribution ad-hoc --bind-asc-key <id>\`:`,
        ),
      ]);
    }),
  );

  describe("an Apple team this account cannot read", () => {
    const setUp = Effect.gen(function* () {
      const org = yield* makeOrg;
      const certificate = yield* org.certificate("store", "team-protected");
      const profile = org.profile("profile-store", certificate, "APP_STORE");
      return { org, certificate, profile };
    });

    it.effect("fails instead of reporting that there are no credentials", () =>
      Effect.gen(function* () {
        const { org, certificate, profile } = yield* setUp;
        const api = org.api({
          teams: [],
          certificates: [certificate],
          profiles: [profile],
          keystores: [yield* org.keystore("own", boundTo(PROJECT_A))],
        });
        const { result, names } = yield* pull(org, api, { profile: "production" });
        const error = failure(result);
        expect(error._tag).toBe("MissingCredentialsError");
        expect(error.message).toContain("protected Apple team");
        expect(error.message).toContain("maintainer");
        expect(error).toHaveProperty(
          "hint",
          expect.stringContaining("configure --platform ios --distribution app-store`"),
        );
        expect(names).not.toContain("credentials.json");
        expect(names).not.toContain("credentials");
      }),
    );

    it.effect("warns about the push key it left out of a configured app", () =>
      Effect.gen(function* () {
        const { org, certificate, profile } = yield* setUp;
        const pushKey = yield* org.pushKey("PUSHKEY001", "team-protected");
        const api = org.api({
          teams: [],
          certificates: [certificate],
          profiles: [profile],
          pushKeys: [pushKey, yield* org.pushKey("PUSHKEY002", "team-other")],
          configurations: [configuration(profile)],
        });
        const { result, json } = yield* pull(org, api, { platform: "ios" });
        expect(json?.["ios"]).not.toHaveProperty("pushKey");
        const { items, warnings } = success(result);
        expect(items).toHaveLength(2);
        expect(warnings).toStrictEqual([expect.stringContaining(`${pushKey.id}: PUSHKEY001`)]);
        expect(warnings[0]).toContain("protected");
        expect(warnings[0]).toContain("--distribution app-store --bind-push-key <id>`:");
        expect(warnings[0]).not.toContain("PUSHKEY002");
      }),
    );
  });

  it.effect("does not fail over an optional key it may not download", () =>
    Effect.gen(function* () {
      const org = yield* makeOrg;
      const keystore = yield* org.keystore("own", boundTo(PROJECT_A));
      const googleKey = yield* org.googleKey("own", boundTo(PROJECT_A));
      const rows = org.api({ keystores: [keystore], googleKeys: [googleKey] });
      const api = {
        ...rows,
        googleServiceAccountKeys: {
          ...rows.googleServiceAccountKeys,
          download: () => Effect.fail(new Forbidden({ message: "protected" })),
        },
      };
      const { result, json } = yield* pull(org, api, { platform: "android" });
      expect(json?.["android"]).toHaveProperty("keystore");
      expect(success(result).warnings[0]).toContain("protected");
    }),
  );

  it.effect("pulls an Android-only project in an organization that has iOS credentials", () =>
    Effect.gen(function* () {
      const org = yield* makeOrg;
      const certificate = yield* org.certificate("store", "team-a");
      const keystore = yield* org.keystore("own", boundTo(PROJECT_A));
      const { ios: _ios, ...expo } = EXPO;
      const api = org.api({
        teams: [{ id: "team-a", ...boundTo() }],
        certificates: [certificate],
        keystores: [keystore],
      });
      const { result, json } = yield* pull(org, api, { expo });
      expect(Object.keys(json ?? {})).toStrictEqual(["android"]);
      expect(success(result)).toMatchObject({
        pulled: 1,
        warnings: [expect.stringContaining("iOS was skipped: the project names no iOS app id.")],
      });
    }),
  );

  describe("a project whose iOS app id is set in a build profile only", () => {
    const setUp = Effect.gen(function* () {
      const org = yield* makeOrg;
      const certificate = yield* org.certificate("store", "team-a");
      const api = org.api({
        teams: [{ id: "team-a", ...boundTo(PROJECT_A) }],
        certificates: [certificate],
        profiles: [org.profile("profile-store", certificate, "APP_STORE")],
        keystores: [yield* org.keystore("own", boundTo(PROJECT_A))],
      });
      const files = {
        "eas.json": JSON.stringify({
          projectId: PROJECT_A,
          projectType: "kmp",
          build: {
            production: { distribution: "store", ios: { bundleIdentifier: IOS_APP } },
            preview: { distribution: "internal" },
          },
        }),
        "android/app/build.gradle": `android { defaultConfig { applicationId "${ANDROID_APP}" } }`,
      };
      return { org, api, files };
    });

    it.effect("says that iOS was skipped, and how to pull it", () =>
      Effect.gen(function* () {
        const { org, api, files } = yield* setUp;
        const { result, json } = yield* pull(org, api, { files });
        expect(Object.keys(json ?? {})).toStrictEqual(["android"]);
        const { warnings } = success(result);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("iOS was skipped");
        expect(warnings[0]).toContain("--profile <name>, or pass --platform ios");
      }),
    );

    it.effect("pulls both platforms with that profile", () =>
      Effect.gen(function* () {
        const { org, api, files } = yield* setUp;
        const { result, json } = yield* pull(org, api, { files, profile: "production" });
        expect(Object.keys(json ?? {})).toStrictEqual(["ios", "android"]);
        expect(success(result)).toMatchObject({ pulled: 3, warnings: [] });
      }),
    );

    it.effect("names the profile when that one does not set it either", () =>
      Effect.gen(function* () {
        const { org, api, files } = yield* setUp;
        const { result } = yield* pull(org, api, { files, profile: "preview" });
        expect(success(result).warnings).toStrictEqual([
          expect.stringContaining('nor the build profile "preview" names an iOS app id'),
        ]);
      }),
    );
  });

  it.effect("keeps the other platform and unknown keys of an existing file", () =>
    Effect.gen(function* () {
      const org = yield* makeOrg;
      const certificate = yield* org.certificate("store", "team-a");
      const api = org.api({
        teams: [{ id: "team-a", ...boundTo(PROJECT_A) }],
        certificates: [certificate],
        profiles: [org.profile("profile-store", certificate, "APP_STORE")],
      });
      const android = { keystore: { keystorePath: "a.jks", keystorePassword: "hand-written" } };
      const extra = [{ bundleIdentifier: "com.example.app.share", path: "share.mobileprovision" }];
      const { json, modes } = yield* pull(org, api, {
        platform: "ios",
        existing: { note: "ours", android, ios: { additionalProvisioningProfiles: extra } },
      });
      expect(json).toMatchObject({
        note: "ours",
        android,
        ios: {
          additionalProvisioningProfiles: extra,
          provisioningProfilePath: "credentials/profile-store.mobileprovision",
        },
      });
      // credentials.json was 0644; the keys directory is new.
      expect(modes.toSorted()).toStrictEqual(["600", "600", "600", "700"]);
    }),
  );

  it.effect("writes nothing for an organization that only has a push key", () =>
    Effect.gen(function* () {
      const org = yield* makeOrg;
      const api = org.api({
        teams: [{ id: "team-a", ...boundTo(PROJECT_A) }],
        pushKeys: [yield* org.pushKey("PUSHKEY001", "team-a")],
      });
      const existing = { android: { keystore: {} } };
      const { result, json } = yield* pull(org, api, { platform: "ios", existing });
      const { pulled, warnings } = success(result);
      expect(pulled).toBe(0);
      expect(warnings[0]).toContain("No iOS signing credentials");
      expect(json).toStrictEqual(existing);
    }),
  );

  it.effect("fails when a certificate and a profile exist but do not belong together", () =>
    Effect.gen(function* () {
      const org = yield* makeOrg;
      const certificate = yield* org.certificate("store", "team-a");
      const gone = { id: "deleted", appleTeamId: "team-a" };
      const api = org.api({
        teams: [{ id: "team-a", ...boundTo(PROJECT_A) }],
        certificates: [certificate],
        profiles: [org.profile("profile-store", gone, "APP_STORE")],
      });
      const { result, names } = yield* pull(org, api, { platform: "ios" });
      expect(result).toMatchObject({ failure: { _tag: "MissingCredentialsError" } });
      expect(names).not.toContain("credentials.json");
    }),
  );

  it.effect("ignores the key files before writing them, however --keys-dir is spelled", () =>
    Effect.gen(function* () {
      const org = yield* makeOrg;
      const keystore = yield* org.keystore("own", boundTo(PROJECT_A));
      const { gitignore, json } = yield* pull(org, org.api({ keystores: [keystore] }), {
        platform: "android",
        keysDir: "./credentials/keys/",
      });
      expect(gitignore).toBe("credentials.json\ncredentials/keys/\n");
      expect(json?.["android"].keystore.keystorePath).toBe(
        `credentials/keys/${keystore.id}.keystore`,
      );
    }),
  );

  it.effect("stops while a vault rotation is pending", () =>
    Effect.gen(function* () {
      const org = yield* makeOrg;
      const rows = org.api({ keystores: [yield* org.keystore("own", boundTo(PROJECT_A))] });
      const api = {
        ...rows,
        orgVault: { ...rows.orgVault, get: () => Effect.succeed({ rotationPending: true }) },
      };
      const { result, names } = yield* pull(org, api, { platform: "android" });
      expect(result).toMatchObject({ failure: { _tag: "Conflict" } });
      expect(names).not.toContain(".gitignore");
    }),
  );

  it.effect.each([
    new Conflict({ message: "Vault rotation pending" }),
    new AuthRequiredError({ message: "Your login is no longer valid." }),
  ])("passes $_tag from the server through", (refusal) =>
    Effect.gen(function* () {
      const org = yield* makeOrg;
      const keystore = yield* org.keystore("own", boundTo(PROJECT_A));
      const api = {
        ...org.api({ groups: [{ name: "Default", androidUploadKeystoreId: keystore.id }] }),
        buildCredentials: { resolve: () => Effect.fail(refusal) },
      };
      const { result } = yield* pull(org, api, { platform: "android" });
      expect(result).toMatchObject({ failure: refusal });
    }),
  );
});
