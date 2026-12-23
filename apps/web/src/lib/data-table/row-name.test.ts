import { rowName } from "./row-name";

const ID = "0123456789abcdef";

describe(rowName, () => {
  it("takes the first line of the message", () => {
    expect(rowName("Fix login\n\nLonger story", ID)).toBe("Fix login");
  });

  it("falls back to the short id without a message", () => {
    expect(rowName(null, ID)).toBe("01234567");
    expect(rowName("  ", ID)).toBe("01234567");
  });
});
