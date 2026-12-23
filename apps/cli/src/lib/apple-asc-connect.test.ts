import { it } from "@effect/vitest";
import AppleUtils from "@expo/apple-utils";
import { Effect } from "effect";

import { AppleConnectError, enableBundleIdCapability } from "./apple-asc-connect";

const { PUSH_NOTIFICATIONS } = AppleUtils.CapabilityType;

const fakeBundleId = (options: { readonly token?: string; readonly enabled?: boolean }) => {
  const hasCapabilityAsync = vi.fn<(type: string) => Promise<unknown>>(async () =>
    options.enabled === true ? { id: "cap-1" } : null,
  );
  const updateBundleIdCapabilityAsync = vi.fn<(change: unknown) => Promise<unknown>>(
    async () => undefined,
  );
  const bundleId = {
    context: options.token === undefined ? {} : { token: options.token },
    hasCapabilityAsync,
    updateBundleIdCapabilityAsync,
  } as unknown as AppleUtils.BundleId;
  return { bundleId, hasCapabilityAsync, updateBundleIdCapabilityAsync };
};

describe(enableBundleIdCapability, () => {
  it.effect("leaves a capability that is already on alone with a token", () =>
    Effect.gen(function* () {
      const fake = fakeBundleId({ token: "jwt", enabled: true });
      yield* enableBundleIdCapability(fake.bundleId, PUSH_NOTIFICATIONS);
      expect(fake.hasCapabilityAsync).toHaveBeenCalledWith(PUSH_NOTIFICATIONS);
      expect(fake.updateBundleIdCapabilityAsync).not.toHaveBeenCalled();
    }),
  );

  it.effect("turns a missing capability on once with a token", () =>
    Effect.gen(function* () {
      const fake = fakeBundleId({ token: "jwt" });
      yield* enableBundleIdCapability(fake.bundleId, PUSH_NOTIFICATIONS);
      expect(fake.updateBundleIdCapabilityAsync).toHaveBeenCalledExactlyOnceWith({
        capabilityType: PUSH_NOTIFICATIONS,
        option: AppleUtils.CapabilityTypeOption.ON,
      });
    }),
  );

  it.effect("updates without the lookup with a cookie session", () =>
    Effect.gen(function* () {
      const fake = fakeBundleId({ enabled: true });
      yield* enableBundleIdCapability(fake.bundleId, PUSH_NOTIFICATIONS);
      expect(fake.hasCapabilityAsync).not.toHaveBeenCalled();
      expect(fake.updateBundleIdCapabilityAsync).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("reports a rejected update as an AppleConnectError", () =>
    Effect.gen(function* () {
      const fake = fakeBundleId({ token: "jwt" });
      fake.updateBundleIdCapabilityAsync.mockRejectedValue(new Error("Not allowed"));
      const error = yield* enableBundleIdCapability(fake.bundleId, PUSH_NOTIFICATIONS).pipe(
        Effect.flip,
      );
      expect(error).toBeInstanceOf(AppleConnectError);
      expect(error).toMatchObject({ step: "apple-enable-capability", message: "Not allowed" });
    }),
  );
});
