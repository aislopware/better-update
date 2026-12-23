import { env } from "cloudflare:workers";
import { Effect, Result } from "effect";

import {
  AppleProvisioningProfileRepo,
  AppleProvisioningProfileRepoLive,
} from "../../../src/repositories/apple-provisioning-profiles";
import { runResultWithLayerAndEnv, runWithLayerAndEnv } from "../../helpers/runtime";

// ── Helpers ───────────────────────────────────────────────────────

const run = async <Ret, Err>(effect: Effect.Effect<Ret, Err, AppleProvisioningProfileRepo>) =>
  runWithLayerAndEnv(effect, AppleProvisioningProfileRepoLive, env);

const runResult = async <Ret, Err>(effect: Effect.Effect<Ret, Err, AppleProvisioningProfileRepo>) =>
  runResultWithLayerAndEnv(effect, AppleProvisioningProfileRepoLive, env);

const insertOrg = async (id: string) =>
  env.DB.prepare(
    `INSERT INTO "organization" ("id", "name", "slug", "created_at") VALUES (?, ?, ?, ?)`,
  )
    .bind(id, `Org ${id}`, id, "2026-01-01T00:00:00Z")
    .run();

const insertAppleTeam = async (id: string, orgId: string) =>
  env.DB.prepare(
    `INSERT INTO "apple_teams" ("id", "organization_id", "apple_team_id", "apple_team_type") VALUES (?, ?, ?, ?)`,
  )
    .bind(id, orgId, `TEAM${id.toUpperCase()}`, "COMPANY_ORGANIZATION")
    .run();

// ── Setup ─────────────────────────────────────────────────────────

beforeAll(async () => {
  await insertOrg("pp-org-1");
  await insertAppleTeam("pp-team-1", "pp-org-1");
});

// ── Tests ─────────────────────────────────────────────────────────

describe("AppleProvisioningProfileRepo — D1 integration", () => {
  it("upsert inserts a new profile and returns it", async () => {
    const result = await run(
      Effect.gen(function* () {
        const repo = yield* AppleProvisioningProfileRepo;
        return yield* repo.upsert({
          id: "pp-profile-1",
          organizationId: "pp-org-1",
          appleTeamId: "pp-team-1",
          appleDistributionCertificateId: null,
          bundleIdentifier: "com.example.app",
          distributionType: "AD_HOC",
          developerPortalIdentifier: null,
          profileName: "My Profile",
          validUntil: null,
          r2Key: "r2/profiles/pp-profile-1.mobileprovision",
          isManaged: true,
          isProtected: false,
          deviceRosterHash: "abc123",
        });
      }),
    );

    expect(result.model.id).toBe("pp-profile-1");
    expect(result.model.bundleIdentifier).toBe("com.example.app");
    expect(result.model.isManaged).toBe(true);
    expect(result.model.deviceRosterHash).toBe("abc123");
    expect(result.previousR2Key).toBeNull();
  });

  it("upsert updates an existing profile and returns the old r2Key when it changes", async () => {
    const result = await run(
      Effect.gen(function* () {
        const repo = yield* AppleProvisioningProfileRepo;
        return yield* repo.upsert({
          id: "pp-profile-1-new",
          organizationId: "pp-org-1",
          appleTeamId: "pp-team-1",
          appleDistributionCertificateId: null,
          bundleIdentifier: "com.example.app",
          distributionType: "AD_HOC",
          developerPortalIdentifier: null,
          profileName: "Updated Profile",
          validUntil: null,
          r2Key: "r2/profiles/pp-profile-1-updated.mobileprovision",
          isManaged: true,
          isProtected: false,
          deviceRosterHash: "def456",
        });
      }),
    );

    expect(result.model.profileName).toBe("Updated Profile");
    expect(result.model.deviceRosterHash).toBe("def456");
    expect(result.previousR2Key).toBe("r2/profiles/pp-profile-1.mobileprovision");
  });

  it("list returns all profiles for an org", async () => {
    const rows = await run(
      Effect.gen(function* () {
        const repo = yield* AppleProvisioningProfileRepo;
        return yield* repo.list({ organizationId: "pp-org-1" });
      }),
    );

    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows.every((row) => row.organizationId === "pp-org-1")).toBe(true);
  });

  it("findByKey finds the row an upsert would replace, or null", async () => {
    const find = async (distributionType: "AD_HOC" | "APP_STORE") =>
      run(
        Effect.gen(function* () {
          const repo = yield* AppleProvisioningProfileRepo;
          return yield* repo.findByKey({
            organizationId: "pp-org-1",
            appleTeamId: "pp-team-1",
            bundleIdentifier: "com.example.app",
            distributionType,
          });
        }),
      );

    await expect(find("AD_HOC")).resolves.toMatchObject({ id: "pp-profile-1" });
    await expect(find("APP_STORE")).resolves.toBeNull();
  });

  it("findById returns the profile", async () => {
    const profile = await run(
      Effect.gen(function* () {
        const repo = yield* AppleProvisioningProfileRepo;
        return yield* repo.findById({ id: "pp-profile-1" });
      }),
    );

    expect(profile.id).toBe("pp-profile-1");
    expect(profile.bundleIdentifier).toBe("com.example.app");
  });

  it("findById fails with NotFound for an unknown id", async () => {
    const result = await runResult(
      Effect.gen(function* () {
        const repo = yield* AppleProvisioningProfileRepo;
        return yield* repo.findById({ id: "pp-does-not-exist" });
      }),
    );

    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure).toMatchObject({ _tag: "NotFound" });
    }
  });
});
