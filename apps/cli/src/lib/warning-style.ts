import { stripVTControlCharacters } from "node:util";

import chalk from "chalk";
import { Console, Effect } from "effect";

import { currentLogPrefix, prefixLine } from "./log-prefix";
import { OutputMode } from "./output-mode";

const hasAnsi = (input: string): boolean => stripVTControlCharacters(input) !== input;

// Conservative pattern set — restrictive to avoid false positives like
// "0 warnings, 1 error" or paths containing the word "warning".
// CocoaPods uses `[!] ...`; Xcode tags deprecation/IDE notices with `[MT]`.
const WARNING_PATTERNS: readonly RegExp[] = [
  /^\s*warning:/iu,
  /^\s*\[!\]/u,
  /^\s*WARNING:/u,
  /^\s*WARN\b/u,
  /\bis deprecated\b/iu,
  /^\s*DEPRECATION\b/iu,
  /\[MT\]/u,
  /⚠/u,
];

export const isWarningLine = (rawLine: string): boolean => {
  const plain = stripVTControlCharacters(rawLine);
  return WARNING_PATTERNS.some((pattern) => pattern.test(plain));
};

/**
 * Style a single output line as a warning. If the line already contains ANSI
 * escapes (the subprocess pre-colored it), only prepend our yellow ⚠ marker
 * so the original colors survive. Otherwise color the whole line yellow.
 */
export const styleWarningLine = (line: string): string =>
  hasAnsi(line) ? `${chalk.yellow("⚠")} ${line}` : chalk.yellow(`⚠ ${line}`);

/**
 * Emit a CLI-owned warning. Suppressed in JSON mode; in human mode writes a
 * yellow, ⚠-prefixed line to stderr so it stands out from regular info logs.
 */
export const printWarn = (message: string): Effect.Effect<void, never, OutputMode> =>
  Effect.gen(function* () {
    const mode = yield* OutputMode;
    if (mode.json) {
      return;
    }
    yield* Console.warn(prefixLine(yield* currentLogPrefix, chalk.yellow(`⚠ warning: ${message}`)));
  });
