import { getPlistDateString, parsePlistXml } from "./plist";

const plist = (inner: string) => `<?xml version="1.0"?><plist version="1.0">${inner}</plist>`;

const nested = (levels: number) =>
  plist(
    `<dict><key>Deep</key>${"<array>".repeat(levels)}<string>end</string>${"</array>".repeat(levels)}</dict>`,
  );

describe(parsePlistXml, () => {
  it("reads what a profile nests and refuses what would overflow the stack", () => {
    expect(parsePlistXml(nested(20))).not.toBeNull();
    expect(parsePlistXml(nested(20_000))).toBeNull();
  });

  it.each(["<date>soon</date>", "<date/>", "<date>999999-01-01T00:00:00Z</date>"])(
    "refuses a plist with %s",
    (date) => {
      expect(parsePlistXml(plist(`<dict><key>ExpirationDate</key>${date}</dict>`))).toBeNull();
    },
  );
});

describe(getPlistDateString, () => {
  it.each([
    ["<date>2030-01-01T00:00:00Z</date>", "2030-01-01T00:00:00.000Z"],
    ["<string>2030-01-01T00:00:00Z</string>", null],
    ["<integer>1</integer>", null],
  ])("reads %s as %j", (value, expected) => {
    const parsed = parsePlistXml(plist(`<dict><key>ExpirationDate</key>${value}</dict>`));
    expect(parsed && getPlistDateString(parsed, "ExpirationDate")).toBe(expected);
  });
});
