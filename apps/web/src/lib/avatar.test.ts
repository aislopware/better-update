import { getInitial } from "./avatar";

describe(getInitial, () => {
  it.each([
    ["ada lovelace", "A"],
    ["  ada", "A"],
    ["🚀 rockets", "🚀"],
    ["👩‍💻 dev", "👩‍💻"],
    ["🇻🇳 team", "🇻🇳"],
    ["", "?"],
    ["   ", "?"],
  ])("shows the first character of %j as %s", (seed, initial) => {
    expect(getInitial(seed)).toBe(initial);
  });
});
