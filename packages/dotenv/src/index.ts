/**
 * The one dotenv reader and writer of this repository. Node loads it by package name
 * for `cloudflare.config.ts`, so it must stay a single file without relative imports.
 */
export interface DotenvEntry {
  readonly key: string;
  readonly value: string;
}

// `[^\S\n]` is whitespace within one line and `(?![^\n])` the end of a line. `$` and `.`
// would also stop at U+2028, which is an ordinary character in a dotenv value.
//
// A quoted value may span lines, but only counts when nothing except a comment follows
// the closing quote. Otherwise `rest` takes the one line, so a stray quote cannot
// swallow the entries below it.
const ENTRY =
  /(?<![^\n])[^\S\n]*(?:export[^\S\n]+)?(?<key>[\w.-]+)[^\S\n]*=(?:[^\S\n]*(?:"(?<double>[^"\\]*(?:\\[\s\S][^"\\]*)*)"|'(?<single>[^']*)'|`(?<backtick>[^`]*)`)[^\S\n]*(?:#[^\n]*)?|(?<rest>[^\n]*))(?![^\n])/gu;

/** A `#` starts a comment only after whitespace, so `abc#123` and `#fff` stay whole. */
const INLINE_COMMENT = /\s+#.*$/su;

const ESCAPE = /\\(?<char>[\\"$nrt])/gu;
const ESCAPED_CHARACTERS: ReadonlyMap<string, string> = new Map([
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
]);

const unescapeDollar = (value: string): string => value.replaceAll(String.raw`\$`, "$");

/** One pass, so an escaped backslash before an `n` stays a backslash and an `n`. */
const decodeDoubleQuoted = (value: string): string =>
  value.replaceAll(ESCAPE, (_match, char: string) => ESCAPED_CHARACTERS.get(char) ?? char);

const isWrappedIn = (value: string, quote: string): boolean =>
  value.length > 1 && value.startsWith(quote) && value.endsWith(quote);

/** Quotes that do not pair up inside, as in `CONFIG="{"a":1}"`: only the outer two go. */
const stripOuterQuotes = (value: string): string | undefined => {
  if (isWrappedIn(value, '"')) {
    return decodeDoubleQuoted(value.slice(1, -1));
  }
  return isWrappedIn(value, "'") || isWrappedIn(value, "`")
    ? unescapeDollar(value.slice(1, -1))
    : undefined;
};

const parseRest = (rest: string): string => {
  const uncommented = rest.replace(INLINE_COMMENT, "").trim();
  return stripOuterQuotes(rest.trim()) ?? stripOuterQuotes(uncommented) ?? uncommented;
};

const parseMatch = (
  groups: Readonly<Record<string, string | undefined>>,
): readonly DotenvEntry[] => {
  const { key, double, single, backtick, rest } = groups;
  if (key === undefined) {
    return [];
  }
  if (double !== undefined) {
    return [{ key, value: decodeDoubleQuoted(double) }];
  }
  const literal = single ?? backtick;
  if (literal !== undefined) {
    return [{ key, value: unescapeDollar(literal) }];
  }
  return rest === undefined ? [] : [{ key, value: parseRest(rest) }];
};

/** Every `KEY=value` of a dotenv file, in order. Lines that are not one are skipped. */
export const parseDotenvEntries = (content: string): readonly DotenvEntry[] =>
  [...content.replaceAll(/\r\n?/gu, "\n").matchAll(ENTRY)].flatMap(({ groups }) =>
    groups === undefined ? [] : parseMatch(groups),
  );

export const parseDotenvContent = (content: string): Record<string, string> =>
  Object.fromEntries(parseDotenvEntries(content).map(({ key, value }) => [key, value]));

/**
 * Ends in a backslash and reads back whole without quotes. Bun, Node and `dotenv` cut an
 * unquoted value at any `#`, and the parser here decodes `\$` only inside quotes, so
 * values with either need theirs.
 */
const BARE_TRAILING_BACKSLASH = /^(?![\s'"`])[^\n\r#$]*\\$/u;

/**
 * The value as {@link parseDotenvEntries}, `dotenv` and Expo read it back, or undefined
 * when no quote style can hold it.
 *
 * The other readers never unescape a quote or a backslash, so the content picks the
 * quotes instead: single and backtick quotes are literal, and double quotes take a
 * carriage return as `\r`. `$` is always written as `\$`, because `dotenv-expand` and
 * Expo expand a bare one even inside single quotes. No quotes can hold a value that ends
 * in a backslash: Bun and `dotenv` take the last `\'` as an escaped quote, and the value
 * swallows the entries below it.
 */
export const formatDotenvValue = (value: string): string | undefined => {
  if (BARE_TRAILING_BACKSLASH.test(value)) {
    return value;
  }
  if (value.endsWith("\\")) {
    return undefined;
  }
  const escaped = value.replaceAll("$", String.raw`\$`);
  if (!/['\r]/u.test(value)) {
    return `'${escaped}'`;
  }
  if (!/["\\]/u.test(value)) {
    return `"${escaped.replaceAll("\n", String.raw`\n`).replaceAll("\r", String.raw`\r`)}"`;
  }
  return /[`\r]/u.test(value) ? undefined : `\`${escaped}\``;
};
