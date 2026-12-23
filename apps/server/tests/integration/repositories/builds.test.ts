import { env } from "cloudflare:workers";
import { Effect, Layer, Result } from "effect";

import { BuildRepo, BuildRepoLive } from "../../../src/repositories/builds";
import {
  InstallArtifactRepo,
  InstallArtifactRepoLive,
} from "../../../src/repositories/install-artifacts";
import { auditEntryFor } from "../../helpers/audit-entry";
import { runResultWithLayerAndEnv, runWithLayerAndEnv } from "../../helpers/runtime";

import type { BuildRepository } from "../../../src/repositories/builds";

// ── Helpers ───────────────────────────────────────────────────────

const repoLayer = Layer.mergeAll(BuildRepoLive, InstallArtifactRepoLive);

const run = async <Ret, Err>(effect: Effect.Effect<Ret, Err, BuildRepo | InstallArtifactRepo>) =>
  runWithLayerAndEnv(effect, repoLayer, env);

const runResult = async <Ret, Err>(effect: Effect.Effect<Ret, Err, BuildRepo>) =>
  runResultWithLayerAndEnv(effect, BuildRepoLive, env);

const insertOrg = async (id: string) =>
  env.DB.prepare(
    `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, ?, ?, ?)`,
  )
    .bind(id, `Org ${id}`, `${id}-slug`, "2024-01-01T00:00:00Z")
    .run();

const insertProject = async (id: string, organizationId: string) =>
  env.DB.prepare(
    `INSERT INTO "projects" ("id", "organization_id", "name", "slug", "created_at") VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(id, organizationId, `Project ${id}`, `test-${id}`, "2024-01-01T00:00:00Z")
    .run();

const seedBuild = async (params: {
  readonly id: string;
  readonly projectId: string;
  readonly createdAt: string;
  readonly message?: string;
  readonly gitCommit?: string;
  readonly gitRef?: string;
}) =>
  env.DB.prepare(
    `INSERT INTO "builds" ("id", "project_id", "platform", "profile", "distribution", "runtime_version", "app_version", "bundle_id", "git_ref", "git_commit", "message", "metadata_json", "created_at") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      params.id,
      params.projectId,
      "ios",
      "production",
      "ad-hoc",
      "1.0.0",
      "1.2.3",
      "com.example.app",
      params.gitRef ?? null,
      params.gitCommit ?? null,
      params.message ?? "Seed build",
      "{}",
      params.createdAt,
    )
    .run();

const seedArtifact = async (buildId: string, r2Key: string) =>
  env.DB.prepare(
    `INSERT INTO "build_artifacts" ("build_id", "r2_key", "format", "content_type", "byte_size", "sha256", "created_at") VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      buildId,
      r2Key,
      "ipa",
      "application/octet-stream",
      2048,
      `sha-${buildId}`,
      "2024-01-05T00:00:00Z",
    )
    .run();

const insertParams = (id: string, projectId: string) => ({
  id,
  projectId,
  platform: "ios" as const,
  profile: "production",
  distribution: "ad-hoc" as const,
  runtimeVersion: "2.0.0",
  appVersion: "9.9.9",
  buildNumber: "42",
  bundleId: "com.example.new",
  gitRef: "main",
  gitCommit: "abc123",
  gitDirty: true,
  message: "Fresh build",
  metadataJson: "{}",
  fingerprintHash: "fp-new",
  artifact: {
    r2Key: `builds/${id}.ipa`,
    format: "ipa" as const,
    contentType: "application/octet-stream",
    byteSize: 4096,
    sha256: "deadbeef",
  },
});

const deleteBuild = (repo: BuildRepository, id: string) =>
  repo.deleteById({
    id,
    audit: auditEntryFor("org-build", {
      action: "build.delete",
      resourceType: "build",
      resourceId: id,
    }),
  });

// ── Setup ─────────────────────────────────────────────────────────

beforeAll(async () => {
  await insertOrg("org-build");
  await insertProject("p-list", "org-build");
  await insertProject("p-mut", "org-build");
  await insertProject("p-search", "org-build");
  // Two builds, oldest first; `bl-new` is the newer one.
  await seedBuild({ id: "bl-old", projectId: "p-list", createdAt: "2024-01-02T00:00:00Z" });
  await seedBuild({ id: "bl-new", projectId: "p-list", createdAt: "2024-01-04T00:00:00Z" });
  await seedArtifact("bl-old", "builds/bl-old.ipa");
  await seedArtifact("bl-new", "builds/bl-new.ipa");
  // Search fixtures: distinct message / git commit / git ref per build.
  await seedBuild({
    id: "bs-login",
    projectId: "p-search",
    createdAt: "2024-01-02T00:00:00Z",
    message: "Fix Login crash",
    gitCommit: "A1b2C3d4E5",
    gitRef: "feature/login-form",
  });
  await seedBuild({
    id: "bs-deps",
    projectId: "p-search",
    createdAt: "2024-01-03T00:00:00Z",
    message: "Bump deps",
    gitCommit: "ffeeddcc00",
    gitRef: "main",
  });
});

// ── Tests ─────────────────────────────────────────────────────────

describe("BuildRepo — D1 integration (Kysely + LEFT JOIN)", () => {
  it("lists builds with total, newest first", async () => {
    const page = await run(
      Effect.gen(function* () {
        const repo = yield* BuildRepo;
        return yield* repo.list({
          projectId: "p-list",
          sort: "createdAt",
          order: "desc",
          limit: 10,
          offset: 0,
        });
      }),
    );

    expect(page.total).toBe(2);
    expect(page.items.map((build) => build.id)).toStrictEqual(["bl-new", "bl-old"]);
  });

  it("lists builds matching a case-insensitive message/commit/ref search, totals respecting it", async () => {
    const search = async (query: string) =>
      run(
        Effect.gen(function* () {
          const repo = yield* BuildRepo;
          return yield* repo.list({
            projectId: "p-search",
            query,
            sort: "createdAt",
            order: "desc",
            limit: 10,
            offset: 0,
          });
        }),
      );

    // "login" hits bs-login twice (message + git ref) but must surface once.
    const byMessage = await search("LOGIN");
    expect(byMessage.total).toBe(1);
    expect(byMessage.items.map((build) => build.id)).toStrictEqual(["bs-login"]);

    const byCommit = await search("a1b2c3");
    expect(byCommit.total).toBe(1);
    expect(byCommit.items.map((build) => build.id)).toStrictEqual(["bs-login"]);

    const byRef = await search("main");
    expect(byRef.total).toBe(1);
    expect(byRef.items.map((build) => build.id)).toStrictEqual(["bs-deps"]);

    const noMatch = await search("zzz-no-such");
    expect(noMatch.total).toBe(0);
    expect(noMatch.items).toHaveLength(0);
  });

  it("findById returns the build joined with its artifact", async () => {
    const build = await run(
      Effect.gen(function* () {
        const repo = yield* BuildRepo;
        return yield* repo.findById({ id: "bl-new" });
      }),
    );

    expect(build.id).toBe("bl-new");
    expect(build.platform).toBe("ios");
    expect(build.distribution).toBe("ad-hoc");
    expect(build.artifact).toMatchObject({
      r2Key: "builds/bl-new.ipa",
      format: "ipa",
      byteSize: 2048,
    });
  });

  it("findInstallInfoById returns install metadata via the artifact join", async () => {
    const info = await run(
      Effect.gen(function* () {
        const repo = yield* BuildRepo;
        return yield* repo.findInstallInfoById({ id: "bl-old" });
      }),
    );

    expect(info).toStrictEqual({
      distribution: "ad-hoc",
      bundleId: "com.example.app",
      appVersion: "1.2.3",
      message: "Seed build",
      r2Key: "builds/bl-old.ipa",
    });
  });

  it("findById fails with NotFound for a missing build", async () => {
    const result = await runResult(
      Effect.gen(function* () {
        const repo = yield* BuildRepo;
        return yield* repo.findById({ id: "does-not-exist" });
      }),
    );

    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure).toMatchObject({ _tag: "NotFound" });
    }
  });

  it("insert persists the build and its artifact atomically", async () => {
    const created = await run(
      Effect.gen(function* () {
        const repo = yield* BuildRepo;
        return yield* repo.insert(insertParams("b-ins", "p-mut"));
      }),
    );
    expect(created.id).toBe("b-ins");
    expect(created.gitDirty).toBe(true);

    const reread = await run(
      Effect.gen(function* () {
        const repo = yield* BuildRepo;
        return yield* repo.findById({ id: "b-ins" });
      }),
    );
    expect(reread.artifact).toMatchObject({ r2Key: "builds/b-ins.ipa", byteSize: 4096 });
    expect(reread.gitDirty).toBe(true);
  });

  it("deleteById removes the build and is NotFound thereafter", async () => {
    await run(
      Effect.gen(function* () {
        const repo = yield* BuildRepo;
        return yield* repo.insert(insertParams("b-del", "p-mut"));
      }),
    );

    const keys = await run(
      Effect.gen(function* () {
        const repo = yield* BuildRepo;
        const owned = yield* repo.findOwnedR2Keys({ id: "b-del" });
        yield* deleteBuild(repo, "b-del");
        return owned;
      }),
    );
    expect(keys).toStrictEqual(["builds/b-del.ipa"]);

    const afterDelete = await runResult(
      Effect.gen(function* () {
        const repo = yield* BuildRepo;
        return yield* deleteBuild(repo, "b-del");
      }),
    );
    expect(Result.isFailure(afterDelete)).toBe(true);
    if (Result.isFailure(afterDelete)) {
      expect(afterDelete.failure).toMatchObject({ _tag: "NotFound" });
    }
  });

  it("surfaces an attached universal APK on reads and names its key among the owned ones", async () => {
    await run(
      Effect.gen(function* () {
        const repo = yield* BuildRepo;
        yield* repo.insert(insertParams("b-apk", "p-mut"));
        const installRepo = yield* InstallArtifactRepo;
        yield* installRepo.upsert({
          buildId: "b-apk",
          r2Key: "builds/b-apk.universal.apk",
          contentType: "application/vnd.android.package-archive",
          byteSize: 2048,
          sha256: "cafebabe",
        });
      }),
    );

    const reread = await run(
      Effect.gen(function* () {
        const repo = yield* BuildRepo;
        return yield* repo.findById({ id: "b-apk" });
      }),
    );
    expect(reread.installArtifact).toMatchObject({
      r2Key: "builds/b-apk.universal.apk",
      byteSize: 2048,
      sha256: "cafebabe",
    });

    const keys = await run(
      Effect.gen(function* () {
        const repo = yield* BuildRepo;
        const owned = yield* repo.findOwnedR2Keys({ id: "b-apk" });
        yield* deleteBuild(repo, "b-apk");
        return owned;
      }),
    );
    expect(keys).toStrictEqual(["builds/b-apk.ipa", "builds/b-apk.universal.apk"]);

    // The install row cascaded away with the build.
    const key = await run(
      Effect.gen(function* () {
        const installRepo = yield* InstallArtifactRepo;
        return yield* installRepo.findR2KeyByBuildId({ buildId: "b-apk" });
      }),
    );
    expect(key).toBeNull();
  });
});
