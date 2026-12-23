const STRING_OR_INTEGER = /"(?:\\.|[^"\\])*"|(?<![\d.eE+-])-?\d+(?![\d.eE])/gu;

/**
 * Parse a JSON file that is to be written back with `JSON.stringify`. Undefined
 * when that would lose content: comments and other JSON5 syntax, or an integer
 * that a JS number cannot hold and that would come back as another one.
 */
export const parseRewritableJson = (text: string): unknown => {
  try {
    const parsed: unknown = JSON.parse(text);
    const integers = [...text.matchAll(STRING_OR_INTEGER)]
      .map(([token]) => token)
      .filter((token) => !token.startsWith('"'));
    return integers.every((token) => String(Number(token)) === token) ? parsed : undefined;
  } catch {
    return undefined;
  }
};
