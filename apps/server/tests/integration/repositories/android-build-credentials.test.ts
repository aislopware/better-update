import { env } from "cloudflare:workers";
import { Effect, Result } from "effect";

import {
  AndroidBuildCredentialsRepo,
  AndroidBuildCredentialsRepoLive,
} from "../../../src/repositories/android-build-credentials";
import { runResultWithLayerAndEnv, runWithLayerAndEnv } from "../../helpers/runtime";
import { seedD1 } from "../../helpers/seed-d1";

const APP_ID = "abc-app-1";
const NOW = "2026-02-02T00:00:00Z";

const update = async (
  params: { readonly id: string } & Pick<
    Parameters<typeof AndroidBuildCredentialsRepo.Service.update>[0],
    "isDefault" | "name"
  >,
) =>
  runResultWithLayerAndEnv(
    AndroidBuildCredentialsRepo.pipe(
      Effect.flatMap((repo) =>
        repo.update({ ...params, androidApplicationIdentifierId: APP_ID, updatedAt: NOW }),
      ),
    ),
    AndroidBuildCredentialsRepoLive,
    env,
  );

const defaultNames = async () => {
  const groups = await runWithLayerAndEnv(
    AndroidBuildCredentialsRepo.pipe(
      Effect.flatMap((repo) =>
        repo.listByAppIdentifier({ androidApplicationIdentifierId: APP_ID }),
      ),
    ),
    AndroidBuildCredentialsRepoLive,
    env,
  );
  return groups.filter((group) => group.isDefault).map((group) => group.name);
};

beforeAll(async () => {
  await seedD1(`
    INSERT INTO "organization" ("id", "name", "slug", "created_at")
      VALUES ('abc-org', 'Org', 'abc-org', '${NOW}');
    INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at")
      VALUES ('abc-proj', 'abc-org', 'Proj', 'abc-proj', '${NOW}');
    INSERT INTO "android_application_identifiers" ("id", "organization_id", "project_id", "package_name")
      VALUES ('${APP_ID}', 'abc-org', 'abc-proj', 'com.example.app');
    INSERT INTO "android_build_credentials"
      ("id", "organization_id", "android_application_identifier_id", "name", "is_default")
      VALUES ('abc-default', 'abc-org', '${APP_ID}', 'Default', 1),
             ('abc-staging', 'abc-org', '${APP_ID}', 'Staging', 0),
             ('abc-qa', 'abc-org', '${APP_ID}', 'QA', 0);
  `);
});

describe(AndroidBuildCredentialsRepo, () => {
  it("keeps the old default when a promotion collides on the name", async () => {
    const result = await update({ id: "abc-qa", name: "Staging", isDefault: true });

    expect(Result.isFailure(result) && result.failure).toMatchObject({ _tag: "Conflict" });
    await expect(defaultNames()).resolves.toStrictEqual(["Default"]);
  });

  it("reports a plain rename onto a taken name as Conflict", async () => {
    const result = await update({ id: "abc-qa", name: "Staging" });

    expect(Result.isFailure(result) && result.failure).toMatchObject({ _tag: "Conflict" });
  });

  it("renames and promotes a group, demoting the old default", async () => {
    const result = await update({ id: "abc-qa", name: "Preview", isDefault: true });

    expect(Result.isSuccess(result)).toBe(true);
    await expect(defaultNames()).resolves.toStrictEqual(["Preview"]);
  });
});
