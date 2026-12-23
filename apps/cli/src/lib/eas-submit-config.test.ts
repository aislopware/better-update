import { it } from "@effect/vitest";
import { Effect, Exit } from "effect";

import {
  parseSubmitProfile,
  resolveAndroidSubmitProfile,
  resolveEasSubmitProfile,
} from "./eas-submit-config";

describe(parseSubmitProfile, () => {
  it("parses an iOS submit profile with all fields", () => {
    const profile = parseSubmitProfile({
      ios: {
        appleId: "owner@example.com",
        ascAppId: "1234567890",
        appleTeamId: "ABCDE12345",
        ascApiKeyPath: "./AuthKey_ABC123.p8",
        ascApiKeyId: "ABC123XYZ0",
        ascApiKeyIssuerId: "12345678-1234-1234-1234-123456789012",
        sku: "MYAPP-001",
        language: "en-US",
        companyName: "Acme Inc",
        appName: "My App",
        bundleIdentifier: "com.example.app",
        metadataPath: "./store.config.json",
        groups: ["internal-testers", "beta"],
      },
    });
    expect(profile?.ios?.appleId).toBe("owner@example.com");
    expect(profile?.ios?.bundleIdentifier).toBe("com.example.app");
    expect(profile?.ios?.groups).toStrictEqual(["internal-testers", "beta"]);
  });

  it("parses an Android submit profile with track + rollout", () => {
    const profile = parseSubmitProfile({
      android: {
        serviceAccountKeyPath: "./pc-api-key.json",
        track: "production",
        releaseStatus: "inProgress",
        changesNotSentForReview: false,
        rollout: 0.1,
        applicationId: "com.example.app",
      },
    });
    expect(profile?.android?.track).toBe("production");
    expect(profile?.android?.releaseStatus).toBe("inProgress");
    expect(profile?.android?.rollout).toBe(0.1);
  });

  it("returns undefined for non-object input", () => {
    expect(parseSubmitProfile("not an object")).toBeUndefined();
    expect(parseSubmitProfile(null)).toBeUndefined();
  });
});

describe(resolveEasSubmitProfile, () => {
  it("resolves a single profile without extends", async () => {
    const result = await Effect.runPromiseExit(
      resolveEasSubmitProfile(
        {
          production: { ios: { bundleIdentifier: "com.example.app" } },
        },
        "production",
      ),
    );
    expect(Exit.isSuccess(result)).toBe(true);
    if (Exit.isSuccess(result)) {
      expect(result.value.ios?.bundleIdentifier).toBe("com.example.app");
    }
  });

  it("merges extends chain (overlay wins)", async () => {
    const result = await Effect.runPromiseExit(
      resolveEasSubmitProfile(
        {
          base: {
            ios: { bundleIdentifier: "com.example.app", sku: "BASE" },
            android: { applicationId: "com.example.app", track: "internal" },
          },
          production: {
            extends: "base",
            ios: { sku: "PROD" },
            android: { track: "production" },
          },
        },
        "production",
      ),
    );
    expect(Exit.isSuccess(result)).toBe(true);
    if (Exit.isSuccess(result)) {
      expect(result.value.ios?.bundleIdentifier).toBe("com.example.app");
      expect(result.value.ios?.sku).toBe("PROD");
      expect(result.value.android?.track).toBe("production");
    }
  });

  it("fails when profile not found", async () => {
    const result = await Effect.runPromiseExit(resolveEasSubmitProfile({ base: {} }, "missing"));
    expect(Exit.isFailure(result)).toBe(true);
  });

  it("fails when extends chain cycles", async () => {
    const result = await Effect.runPromiseExit(
      resolveEasSubmitProfile(
        {
          alpha: { extends: "beta" },
          beta: { extends: "alpha" },
        },
        "alpha",
      ),
    );
    expect(Exit.isFailure(result)).toBe(true);
  });

  it("fails when no submit profiles provided", async () => {
    const result = await Effect.runPromiseExit(resolveEasSubmitProfile(undefined, "production"));
    expect(Exit.isFailure(result)).toBe(true);
  });
});

describe(resolveAndroidSubmitProfile, () => {
  /** What an Android submit gets from the `production` profile of this `submit` section. */
  const resolveAndroid = (submit: Record<string, unknown>) =>
    Effect.gen(function* () {
      const profiles = Object.fromEntries(
        Object.entries(submit).flatMap(([name, raw]) => {
          const parsed = parseSubmitProfile(raw);
          return parsed === undefined ? [] : [[name, parsed] as const];
        }),
      );
      const resolved = yield* resolveEasSubmitProfile(profiles, "production");
      return yield* resolveAndroidSubmitProfile(resolved, "production");
    });

  it.effect("passes a valid release through", () =>
    Effect.gen(function* () {
      const android = { track: "beta", releaseStatus: "inProgress", rollout: 0.1 };
      expect(yield* resolveAndroid({ production: { android } })).toStrictEqual(android);
      expect(yield* resolveAndroid({ production: { ios: {} } })).toBeUndefined();
    }),
  );

  it.effect.each([
    { releaseStatus: "Draft" },
    { releaseStatus: "paused" },
    { releaseStatus: true },
    { releaseStatus: null },
  ])("refuses %j instead of releasing to everyone", (android) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(resolveAndroid({ production: { android } }));
      expect(error._tag).toBe("BuildProfileError");
      expect(error.message).toContain("submit.production.android.releaseStatus");
      expect(error.message).toContain(JSON.stringify(android.releaseStatus));
      expect(error.message).toContain("completed, draft, halted, inProgress");
    }),
  );

  it.effect.each([0, 1, 10, "0.1"])("refuses the rollout %j", (rollout) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        resolveAndroid({ production: { android: { releaseStatus: "inProgress", rollout } } }),
      );
      expect(error.message).toContain("submit.production.android.rollout");
    }),
  );

  it.effect("checks the merged profile: an inherited bad value fails, an overridden one not", () =>
    Effect.gen(function* () {
      const base = { android: { releaseStatus: "Draft" } };
      const error = yield* Effect.flip(resolveAndroid({ base, production: { extends: "base" } }));
      expect(error.message).toContain('"Draft"');
      expect(
        yield* resolveAndroid({
          base,
          production: { extends: "base", android: { releaseStatus: "draft" } },
        }),
      ).toStrictEqual({ releaseStatus: "draft" });
    }),
  );
});
