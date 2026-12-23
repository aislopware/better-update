import { escapeRegExp } from "es-toolkit";

/**
 * Set or append `KEY=value` in a `.env` file body, mirroring the line-based
 * reader used by react-native-config (`dotenv.gradle` on Android,
 * `BuildDotenvConfig.rb` on iOS): values are written raw and single-line. The
 * reader takes `export KEY =` too and keeps the last definition of a key, so the
 * last one is replaced in place and the others are dropped; a new key is
 * appended at the end. Returns the updated body.
 */
export const setEnvVar = (content: string, key: string, value: string): string => {
  const definition = new RegExp(String.raw`^\s*(?:export\s+)?${escapeRegExp(key)}\s*=`, "u");
  const lines = content.split("\n");
  const last = lines.findLastIndex((line) => definition.test(line));
  return last === -1
    ? `${content.replace(/\n*$/u, "")}\n${key}=${value}\n`
    : lines
        .flatMap((line, index) => {
          if (index === last) {
            return [`${key}=${value}${line.endsWith("\r") ? "\r" : ""}`];
          }
          return definition.test(line) ? [] : [line];
        })
        .join("\n");
};

/** Apply a batch of `KEY=value` upserts in order (later entries win on a dup key). */
export const setEnvVars = (
  content: string,
  entries: readonly (readonly [key: string, value: string])[],
): string => entries.reduce((acc, [key, value]) => setEnvVar(acc, key, value), content);
