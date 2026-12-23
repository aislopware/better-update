import { it } from "@effect/vitest";
import { Effect } from "effect";

import type { Build } from "@expo/apple-utils";

import { withdrawBetaReview } from "./testflight-review";

const buildWith = (deleteAsync: () => Promise<void>) =>
  ({
    id: "build-1",
    getBetaAppReviewSubmissionAsync: async () => ({ deleteAsync }),
  }) as unknown as Build;

describe(withdrawBetaReview, () => {
  it.effect("withdraws the build's submission", () =>
    Effect.gen(function* () {
      const result = yield* withdrawBetaReview(buildWith(async () => undefined));
      expect(result).toStrictEqual({ buildId: "build-1", withdrawn: true });
    }),
  );

  it.effect("points at App Store Connect when Apple refuses", () =>
    Effect.gen(function* () {
      const refused = buildWith(async () => {
        throw new Error("does not allow 'DELETE'");
      });
      const error = yield* Effect.flip(withdrawBetaReview(refused));
      expect(error._tag).toBe("AppStoreError");
      expect(error.message).toContain("does not allow 'DELETE'");
      expect(error.message).toContain("App Store Connect and withdraw it there");
    }),
  );
});
