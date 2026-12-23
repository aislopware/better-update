/**
 * Where a Groovy `build.gradle` sets its version, and what each statement's
 * value is. Read as text, with no Gradle at hand: whatever is not understood in
 * full counts as unknown, because a store cannot take a wrong version back.
 */
import { upperFirst } from "es-toolkit";

export type VersionField = "versionCode" | "versionName";

const blank = (text: string): string =>
  text.replaceAll(/[^\r\n]/gu, (char) => " ".repeat(char.length));

// A comment or a string, whichever starts first, so that `//` in a URL is no
// comment. The first double-quoted form allows for quotes in a `${...}`.
const COMMENT_OR_STRING =
  /\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|\$\{(?:"[^"\r\n]*"|'[^'\r\n]*'|[^{}"'\r\n])*\}|\$(?!\{)|[^"\\$\r\n])*"|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'/gu;

interface GradleSource {
  /** The text with its comments blanked out. */
  readonly code: string;
  /** `code` with the contents of its strings blanked out as well, quotes kept. */
  readonly outline: string;
}

/** Views of a Groovy text to search in; an offset is the same in each and in `text`. */
const readGradle = (text: string): GradleSource => ({
  code: text.replaceAll(COMMENT_OR_STRING, (token) =>
    token.startsWith("/") ? blank(token) : token,
  ),
  outline: text.replaceAll(COMMENT_OR_STRING, (token) =>
    token.startsWith("/")
      ? blank(token)
      : `${token.charAt(0)}${blank(token.slice(1, -1))}${token.charAt(0)}`,
  ),
});

interface Span {
  readonly start: number;
  readonly end: number;
}

/** Where the block that opens at `open` ends. */
const blockEnd = (outline: string, open: number): number => {
  let depth = 0;
  for (let index = open; index < outline.length; index += 1) {
    const char = outline.charAt(index);
    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return index;
      }
    }
  }
  return outline.length;
};

/** The blocks whose opening `pattern` matches up to its brace. */
const blocksOf = (outline: string, pattern: RegExp): readonly Span[] =>
  [...outline.matchAll(pattern)].map((match) => ({
    start: match.index,
    end: blockEnd(outline, match.index + match[0].length - 1),
  }));

const isIn =
  ({ start }: Span) =>
  (block: Span): boolean =>
    block.start < start && start < block.end;

// `versionCode 1`, `versionCode = 1`, `versionCode(1)` and `setVersionCode(1)`,
// but no use of the value such as `versionCode == 1` or `versionCode as String`, and
// no extra property (`ext.versionCode = 1`), which only holds a value of that name.
const SETTER: Record<VersionField, RegExp> = {
  versionCode:
    /(?<!\bext\s*\.\s*)\b(?:versionCode|setVersionCode)(?:[ \t]*=(?![=~])\s*|[ \t]*(?=\()|[ \t]+(?=[\w"'$])(?!(?:as|in|instanceof)\b))/gu,
  versionName:
    /(?<!\bext\s*\.\s*)\b(?:versionName|setVersionName)(?:[ \t]*=(?![=~])\s*|[ \t]*(?=\()|[ \t]+(?=[\w"'$])(?!(?:as|in|instanceof)\b))/gu,
};

// A line that ends or starts like this goes on with the expression before it.
const GOES_ON_AFTER = /[-+*/%?:.,=<>&|^]\s*$/u;
const CONTINUES_LINE = /^\s*(?:[-+*/%?:.<>&|^]|[!=]=)/u;

/** Where the expression that starts at `start` ends; it may span lines. */
const expressionEnd = (outline: string, start: number): number => {
  let depth = 0;
  for (let index = start; index < outline.length; index += 1) {
    const char = outline.charAt(index);
    if ("([{".includes(char)) {
      depth += 1;
    } else if (depth > 0) {
      depth -= ")]}".includes(char) ? 1 : 0;
    } else if (char === "}" || char === ";") {
      return index;
    } else if (
      (char === "\n" || char === "\r") &&
      !GOES_ON_AFTER.test(outline.slice(start, index)) &&
      !CONTINUES_LINE.test(outline.slice(index))
    ) {
      return index;
    }
  }
  return outline.length;
};

interface FieldValue extends Span {
  /** Whether the statement names `defaultConfig` itself, as in `defaultConfig.versionCode = 1`. */
  readonly ofDefaultConfig: boolean;
}

/** The value of every statement that sets `field`. */
const fieldValues = (outline: string, field: VersionField): readonly FieldValue[] => {
  const extraProperties = blocksOf(outline, /\bext\s*\{/gu);
  return [...outline.matchAll(SETTER[field])]
    .map((match) => {
      const start = match.index + match[0].length;
      const value = outline.slice(start, expressionEnd(outline, start));
      return {
        start,
        end: start + value.trimEnd().length,
        ofDefaultConfig: /\bdefaultConfig\s*\.\s*$/u.test(outline.slice(0, match.index)),
      };
    })
    .filter((value) => !extraProperties.some(isIn(value)));
};

interface FlavorBlock extends Span {
  /** Unknown for a block that configures every flavor, or one with a computed name. */
  readonly name: string | undefined;
}

// `pro {`, `create("pro") {` and `"pro" {`.
const FLAVOR_NAME = /^(?:(?:\w+\s*\(?\s*)?["'](?<quoted>[\w.-]+)["']\s*\)?|(?<bare>\w+))$/u;
const EVERY_FLAVOR = new Set(["all", "each", "configureEach"]);

const flavorName = (beforeBrace: string): string | undefined => {
  const statement = beforeBrace.replace(/^[\s\S]*[;\r\n]/u, "").trim();
  const groups = FLAVOR_NAME.exec(statement)?.groups;
  const name = groups?.["quoted"] ?? groups?.["bare"];
  return name === undefined || EVERY_FLAVOR.has(name) ? undefined : name;
};

/** The blocks directly inside the span. */
const flavorsIn = ({ code, outline }: GradleSource, { start, end }: Span) => {
  const flavors: FlavorBlock[] = [];
  let from = start;
  let open = outline.indexOf("{", from);
  while (open !== -1 && open < end) {
    const close = blockEnd(outline, open);
    flavors.push({ start: open, end: close, name: flavorName(code.slice(from, open)) });
    from = close + 1;
    open = outline.indexOf("{", from);
  }
  return flavors;
};

const flavorBlocks = (source: GradleSource): readonly FlavorBlock[] =>
  [...source.outline.matchAll(/\bproductFlavors\s*(?:\.\s*(?<name>\w+)\s*)?\{/gu)].flatMap(
    (match) => {
      const open = match.index + match[0].length - 1;
      const end = blockEnd(source.outline, open);
      const name = match.groups?.["name"];
      return name === undefined
        ? flavorsIn(source, { start: open + 1, end })
        : [{ start: open, end, name: flavorName(name) }];
    },
  );

type FlavorUse = "built" | "other" | "unclear";

const startsNewWord = (text: string): boolean => !/^\p{Ll}/u.test(text);

/** Whether a flavor's name can be one of several in a variant's, as `pro` in `freePro`. */
const isPartOf = (name: string, variant: string): boolean =>
  (variant.startsWith(name) && startsNewWord(variant.slice(name.length))) ||
  variant.split(upperFirst(name)).slice(1).some(startsNewWord);

/** What each flavor block has to do with a build of `flavor`, which is unset when no profile names one. */
const readFlavors = (source: GradleSource, flavor: string | undefined) => {
  const blocks = flavorBlocks(source);
  const isBuilt = (name: string | undefined) =>
    name !== undefined && flavor !== undefined && upperFirst(name) === upperFirst(flavor);
  const declared = blocks.some(({ name }) => isBuilt(name));
  const useOf = (name: string | undefined): FlavorUse => {
    if (isBuilt(name)) {
      return "built";
    }
    return flavor !== undefined && name !== undefined && (declared || !isPartOf(name, flavor))
      ? "other"
      : "unclear";
  };
  return blocks.map(({ start, end, name }) => ({ start, end, use: useOf(name) }));
};

// `project.env.get("KEY")`, in an outline: one inside a longer string is not found.
const ENV_LOOKUP =
  /\b(?:\w+(?:\(\s*["'][^"']*["']\s*\))?\s*\??\.\s*)+env\s*\??\.\s*get\(\s*["'][^"']*["']\s*\)/gu;

const KEY = "§";

// Each step replaces an expression that has the key's value by the key itself.
// The order matters: a conversion needs the parentheses that a later step drops.
const SAME_VALUE: readonly (readonly [RegExp, string])[] = [
  // Conversions.
  [
    /(?:new\s+(?:Integer|Long|String)|(?:Integer|Long)\s*\.\s*(?:parseInt|parseLong|valueOf)|String\s*\.\s*valueOf)\s*\(\s*§\s*\)/gu,
    KEY,
  ],
  [/§\s*\??\.\s*(?:toInteger|toLong|toString|trim|intValue|longValue)\s*\(\s*\)/gu, KEY],
  [/§\s+as\s+(?:int|long|Integer|Long|String)\b/gu, KEY],
  [/\(\s*(?:int|long|Integer|Long|String)\s*\)\s*§/gu, KEY],
  // A test that the key is set, which it is once the version is written to it.
  // On any other condition the build may take the other branch.
  [/§\s*!=\s*(?:null|""|'')(?=\s*(?:\)|&&|\?(?![:.])))/gu, KEY],
  [/!\s*§\s*\.\s*isEmpty\s*\(\s*\)(?=\s*(?:\)|&&|\?(?![:.])))/gu, KEY],
  [/§\s*&&\s*§/gu, KEY],
  [/§\s*==\s*(?:null|""|'')\s*\?[^(),?:]*:\s*§/gu, KEY],
  // What the build falls back to without the key: first its calls, then the rest.
  [/(?<=§\s*\?(?::|\s*§\s*:)[^()]*)\([^()]*\)/gu, ""],
  [/§\s*\?(?::|\s*§\s*:)[^(),]*(?=\)|$)/gu, KEY],
  // Parentheses, but not those of a call.
  [/(?<![\w$]\s*)\(\s*§\s*\)/gu, KEY],
];

const simplify = (expression: string): string => {
  const next = SAME_VALUE.reduce(
    (text, [pattern, replacement]) => text.replaceAll(pattern, replacement),
    expression,
  );
  return next === expression ? expression : simplify(next);
};

/**
 * The react-native-config key that holds the whole version, as in
 * `project.env.get("VERSION_CODE_APP").toInteger()`. Only an expression that
 * comes down to the key alone counts: with arithmetic, a second key or a call
 * that is not known, the key may hold just a part of the version.
 */
const wholeValueKey = (value: string): string | undefined => {
  const { code, outline } = readGradle(
    value.replace(/^(?<open>[\s(]*)"\$\{(?<inner>[^{}]*)\}"/u, "$<open>($<inner>)"),
  );
  const keyOf = (lookup: string, index: number) =>
    /["'](?<key>[^"']+)["']\s*\)$/u.exec(code.slice(index, index + lookup.length))?.groups?.["key"];
  const [first] = outline.matchAll(ENV_LOOKUP);
  const key = first === undefined ? undefined : keyOf(first[0], first.index);
  const expression = outline.replaceAll(ENV_LOOKUP, (lookup: string, index: number) =>
    keyOf(lookup, index) === key ? KEY : lookup,
  );
  return simplify(expression).trim() === KEY ? key : undefined;
};

/** A literal: a whole number, or a string however it is put together. */
const isLiteral = (source: GradleSource, { start, end }: Span, field: VersionField): boolean =>
  field === "versionCode"
    ? /^\d+$/u.test(source.code.slice(start, end))
    : /^(?<quote>["'])\s*\k<quote>$/u.test(source.outline.slice(start, end));

export interface VersionStatement extends Span {
  /** The react-native-config key the whole value comes from. */
  readonly key: string | undefined;
  readonly literal: boolean;
}

export interface VersionStatements {
  /** The statements this build takes the field from; none when that cannot be told. */
  readonly effective: readonly VersionStatement[];
  /** Those in the built flavor, which Gradle prefers to the ones in `defaultConfig`. */
  readonly inBuiltFlavor: readonly VersionStatement[];
  /** Those in a flavor that may be the built one. */
  readonly inPossibleFlavor: readonly VersionStatement[];
  /** Those that set `defaultConfig` again after its block. */
  readonly afterBlock: readonly VersionStatement[];
}

/**
 * The statements that decide `field` in a build of `flavor`. `defaultConfig`
 * does, unless a flavor does it again. A file that leaves the field out of
 * `defaultConfig` is followed only when it sets the field once, and not in a
 * flavor that is not built.
 */
export const readVersionStatements = (
  gradle: string,
  field: VersionField,
  flavor: string | undefined,
): VersionStatements => {
  const source = readGradle(gradle);
  const defaultConfig = blocksOf(source.outline, /\bdefaultConfig\s*\{/gu);
  const flavors = readFlavors(source, flavor);
  const statements = fieldValues(source.outline, field).map((value) => ({
    start: value.start,
    end: value.end,
    ofDefaultConfig: value.ofDefaultConfig,
    key: wholeValueKey(gradle.slice(value.start, value.end)),
    literal: isLiteral(source, value, field),
    isDefault: defaultConfig.some(isIn(value)),
    use: flavors.find(isIn(value))?.use,
  }));
  const effective = statements.filter(({ isDefault }) => isDefault);
  if (effective.length > 0) {
    return {
      effective,
      inBuiltFlavor: statements.filter(({ use }) => use === "built"),
      inPossibleFlavor: statements.filter(({ use }) => use === "unclear"),
      afterBlock: statements.filter(
        ({ start, isDefault, ofDefaultConfig }) =>
          ofDefaultConfig && !isDefault && effective.some((earlier) => earlier.start < start),
      ),
    };
  }
  return {
    effective: statements.length === 1 ? statements.filter(({ use }) => use !== "other") : [],
    inBuiltFlavor: [],
    inPossibleFlavor: [],
    afterBlock: [],
  };
};
