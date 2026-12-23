import { clampPatchBaseLimit } from "./updates-helpers";

describe(clampPatchBaseLimit, () => {
  it("leaves room for the update being published above a window of 50", () => {
    expect(clampPatchBaseLimit(51)).toBe(51);
    expect(clampPatchBaseLimit(1000)).toBe(51);
  });

  it("falls back to the default for a limit that names no row", () => {
    expect(clampPatchBaseLimit(undefined)).toBe(10);
    expect(clampPatchBaseLimit(0)).toBe(10);
  });
});
