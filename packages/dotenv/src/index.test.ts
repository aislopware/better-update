/// <reference types="vitest/globals" />

import { formatDotenvValue, parseDotenvContent, parseDotenvEntries } from "./index";

describe(parseDotenvEntries, () => {
  it("parses basic key-value entries and skips comments", () => {
    expect(
      parseDotenvEntries(`
# comment
FOO=bar
EMPTY=
INVALID
`),
    ).toStrictEqual([
      { key: "FOO", value: "bar" },
      { key: "EMPTY", value: "" },
    ]);
  });

  it("supports export prefixes, quoted values, and inline comments", () => {
    expect(
      parseDotenvEntries(`
export API_URL=https://example.com # public URL
SECRET_HASH="value#kept"
SINGLE='also#kept'
MULTILINE="one\\ntwo"
`),
    ).toStrictEqual([
      { key: "API_URL", value: "https://example.com" },
      { key: "SECRET_HASH", value: "value#kept" },
      { key: "SINGLE", value: "also#kept" },
      { key: "MULTILINE", value: "one\ntwo" },
    ]);
  });

  it("keeps hash characters in unquoted values when they are not comment-delimited", () => {
    expect(parseDotenvContent("TOKEN=abc#123\nCOLOR=#fff")).toStrictEqual({
      TOKEN: "abc#123",
      COLOR: "#fff",
    });
  });

  it("drops a comment after a quoted or an empty value", () => {
    expect(
      parseDotenvContent(
        [
          'DOUBLE="updates.example.com" # dashboard',
          "SINGLE='x' # it's a comment",
          "BACKTICK=`x` # c",
          "EMPTY= # none yet",
          'QUOTED_COMMENT="a" # "b"',
        ].join("\n"),
      ),
    ).toStrictEqual({
      DOUBLE: "updates.example.com",
      SINGLE: "x",
      BACKTICK: "x",
      EMPTY: "",
      QUOTED_COMMENT: "a",
    });
  });

  it("reads quoted values that span lines, with either line ending", () => {
    const content =
      'PEM="-----BEGIN-----\nabc==\n-----END-----"\nJSON=\'{\n  "A": 1\n}\'\nNEXT=1\n';
    const expected = {
      PEM: "-----BEGIN-----\nabc==\n-----END-----",
      JSON: '{\n  "A": 1\n}',
      NEXT: "1",
    };
    expect(parseDotenvContent(content)).toStrictEqual(expected);
    expect(parseDotenvContent(content.replaceAll("\n", "\r\n"))).toStrictEqual(expected);
  });

  it("does not let an unterminated quote swallow the entries below it", () => {
    expect(parseDotenvContent(`ONE="open\nTWO='open\nTHREE="3"\nFOUR='4'\nFIVE="\n`)).toStrictEqual(
      {
        ONE: '"open',
        TWO: "'open",
        THREE: "3",
        FOUR: "4",
        FIVE: '"',
      },
    );
  });

  it("removes only the outer quotes when the ones inside do not pair up", () => {
    expect(parseDotenvContent('ONE="{"a":1}"\nTWO="{"a":1}" # c')).toStrictEqual({
      ONE: '{"a":1}',
      TWO: '{"a":1}',
    });
  });

  it("decodes known escapes in double quotes and leaves the others", () => {
    expect(parseDotenvContent(String.raw`ONE="\\d \" \$x C:\\new \d"`)).toStrictEqual({
      ONE: String.raw`\d " $x C:\new \d`,
    });
  });

  it("accepts any whitespace after export and before the key", () => {
    expect(parseDotenvContent("\uFEFFFIRST=1\nexport\tONE=1\n  TWO = 2\nexport=3")).toStrictEqual({
      FIRST: "1",
      ONE: "1",
      TWO: "2",
      export: "3",
    });
  });

  // `env pull` once wrote every value in double quotes with these escapes, and such
  // files are still around to be pushed.
  it.each(["pa$$word", String.raw`{"a":"b\nc"}`, String.raw`C:\new`, "line\r\nline", "it's"])(
    "reads %j written with every special character escaped",
    (value) => {
      const written = value
        .replaceAll(/[\\"$]/gu, String.raw`\$&`)
        .replaceAll("\n", String.raw`\n`)
        .replaceAll("\r", String.raw`\r`);
      expect(parseDotenvContent(`ONE="${written}"\nTWO=1`)).toStrictEqual({ ONE: value, TWO: "1" });
    },
  );
});

describe(formatDotenvValue, () => {
  const values = [
    "",
    "plain",
    "  padded  ",
    "#fff # not a comment",
    "pa$$word $HOME $(id)",
    '{"a":1}',
    String.raw`C:\new\table`,
    String.raw`\$literal`,
    "-----BEGIN-----\nabc==\nKEY=1\n-----END-----\n",
    "line\r\nline",
    "it's",
    "it's\ntwo lines",
    `it's "quoted" and\nC:\\new`,
    "back`tick",
    "separator\u2028inside",
    "C:\\app\\",
    "\\",
    `C:\\it's "x" \`y\`\\`,
  ];

  it.each(values)("round-trips %j", (value) => {
    expect(parseDotenvContent(`ONE=${formatDotenvValue(value)}\nTWO=1`)).toStrictEqual({
      ONE: value,
      TWO: "1",
    });
  });

  it("picks the quotes by content, because other readers do not unescape them", () => {
    expect(formatDotenvValue('{"a":1}')).toBe(`'{"a":1}'`);
    expect(formatDotenvValue(String.raw`C:\new`)).toBe(String.raw`'C:\new'`);
    expect(formatDotenvValue("it's\nhere")).toBe(String.raw`"it's\nhere"`);
    expect(formatDotenvValue(`it's "x"`)).toBe(`\`it's "x"\``);
    // dotenv-expand and Expo expand a bare `$` even inside single quotes.
    expect(formatDotenvValue("pa$$word")).toBe(String.raw`'pa\$\$word'`);
  });

  it("writes a value that ends in a backslash without quotes", () => {
    expect(formatDotenvValue("C:\\app\\")).toBe("C:\\app\\");
    expect(formatDotenvValue("C:\\it's here\\")).toBe("C:\\it's here\\");
  });

  // `dotenv` and Bun read a backslash before the closing quote as escaping it, and then
  // take the next entries as part of the value.
  it.each([
    "C:\\a#b\\",
    "C:\\a #b\\",
    "C:\\$HOME\\",
    " C:\\padded\\",
    "'C:\\quoted'\\",
    "C:\\one\nC:\\two\\",
    "it's #1\\",
  ])("returns undefined for %j, which needs quotes and ends in a backslash", (value) => {
    expect(formatDotenvValue(value)).toBeUndefined();
  });

  it("returns undefined for a value that no quote style can hold", () => {
    expect(formatDotenvValue("'\"`")).toBeUndefined();
    expect(formatDotenvValue('{"a":1}\r\n')).toBeUndefined();
    expect(formatDotenvValue("C:\\\r")).toBeUndefined();
  });
});

describe(parseDotenvContent, () => {
  it("uses the last value for duplicate keys", () => {
    expect(parseDotenvContent("FOO=1\nFOO=2")).toStrictEqual({ FOO: "2" });
  });
});
