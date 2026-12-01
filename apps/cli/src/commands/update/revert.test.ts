import { it } from "@effect/vitest";
import { Effect, Exit } from "effect";

import { failureError } from "../../lib/test-utils";
import { UpdateCommandError } from "./helpers";
import { findPreviousGroupOnBranch } from "./revert";

import type { ApiClient } from "../../services/api-client";

// Newest first: app 5.1.9 and app 5.1.8 both publish to the "production" branch.
const branchUpdates = [
  { groupId: "grp_919_b", platform: "ios", runtimeVersion: "5.1.9" },
  { groupId: "grp_918_b", platform: "ios", runtimeVersion: "5.1.8" },
  { groupId: "grp_919_a", platform: "ios", runtimeVersion: "5.1.9" },
  { groupId: "grp_918_a", platform: "ios", runtimeVersion: "5.1.8" },
];

const stubApi = (items: readonly unknown[]): ApiClient =>
  ({
    updates: {
      list: () => Effect.succeed({ items, total: items.length, page: 1, limit: 100 }),
    },
  }) as unknown as ApiClient;

const params = {
  projectId: "proj_example",
  branchId: "br_example",
  branchName: "production",
  platform: "ios",
} as const;

describe(findPreviousGroupOnBranch, () => {
  it.effect("republishes the previous group of the reverted runtime, not the branch's", () =>
    Effect.gen(function* () {
      const picked = yield* findPreviousGroupOnBranch(stubApi(branchUpdates), {
        ...params,
        runtime: { _tag: "Resolved", runtimeVersions: { ios: "5.1.9" } },
      });
      expect(picked).toBe("grp_919_a");
    }),
  );

  it.effect("refuses with a --runtime-version hint when the runtime is unknown", () =>
    Effect.gen(function* () {
      const exit = yield* findPreviousGroupOnBranch(stubApi(branchUpdates), {
        ...params,
        runtime: { _tag: "Unresolved", reason: "No runtimeVersion configured" },
      }).pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      const error = failureError(exit);
      expect(error).toBeInstanceOf(UpdateCommandError);
      expect(error?.message).toContain("several runtime versions (5.1.9, 5.1.8)");
      expect(error?.message).toContain("No runtimeVersion configured");
      expect(error?.message).toContain("--runtime-version");
    }),
  );

  it.effect("names the runtime when it has no previous group", () =>
    Effect.gen(function* () {
      const exit = yield* findPreviousGroupOnBranch(stubApi(branchUpdates), {
        ...params,
        runtime: { _tag: "Resolved", runtimeVersions: { ios: "5.2.0" } },
      }).pipe(Effect.exit);
      expect(failureError(exit)?.message).toContain(
        'Branch "production" does not have a previous update group for runtime version 5.2.0',
      );
    }),
  );

  it.effect("still reverts a single-runtime branch when the runtime is unknown", () =>
    Effect.gen(function* () {
      const picked = yield* findPreviousGroupOnBranch(
        stubApi(branchUpdates.filter((entry) => entry.runtimeVersion === "5.1.8")),
        { ...params, runtime: { _tag: "Unresolved", reason: "no app config" } },
      );
      expect(picked).toBe("grp_918_a");
    }),
  );
});
