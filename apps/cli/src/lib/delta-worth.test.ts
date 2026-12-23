import { deltaWorthIt } from "./delta-worth";

describe(deltaWorthIt, () => {
  it("keeps a delta under seven eighths of the archive, as generate_appcast does", () => {
    expect(deltaWorthIt(10, 100)).toBe(true);
    expect(deltaWorthIt(87, 100)).toBe(true);
    expect(deltaWorthIt(88, 100)).toBe(false);
  });
});
