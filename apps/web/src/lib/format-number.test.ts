import { compactNumber } from "./format-number";

describe(compactNumber, () => {
  // The digits before the unit, because its spelling follows the reader's locale.
  it.each([
    [0, "0"],
    [950, "950"],
    [1_000_000, "1"],
    [999_999, "1"],
    [25_000_000, "25"],
  ])("shortens %d to %s and a unit", (value, digits) => {
    expect(/\d+/u.exec(compactNumber(value))?.[0]).toBe(digits);
  });
});
