/**
 * Generic never-failing external-tool runner shared by altool and the macOS
 * signing and notarization libs: the Effect always succeeds with an
 * {@link ExecResult}, and callers decide what a non-zero exit means by parsing
 * the captured streams.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { Effect, Schema } from "effect";

import { signalExitCode } from "./child-process";
import { withoutRepository } from "./staged-environment";

const execFileAsync = promisify(execFile);

export interface ExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

// `code` is the exit status, `null` when a signal ended the tool, or an error name
// (`ENOENT`, a buffer overflow) when it never reported one.
const ExecErrorSchema = Schema.Struct({
  code: Schema.optional(Schema.NullOr(Schema.Union([Schema.Number, Schema.String]))),
  signal: Schema.optional(Schema.NullOr(Schema.String)),
  stdout: Schema.optional(Schema.String),
  stderr: Schema.optional(Schema.String),
});

/**
 * The failure's cause when the tool did not simply exit non-zero. Never the message
 * of a signal or exit error: it repeats the whole command line, which can hold a
 * password (`notarytool --password`).
 */
const abnormalCause = (
  bin: string,
  error: unknown,
  { code, signal }: typeof ExecErrorSchema.Type,
): string | undefined => {
  if (typeof code === "string") {
    return String(error);
  }
  return typeof signal === "string" ? `${bin} was killed by ${signal}` : undefined;
};

/** Shell conventions: 127 for a missing binary, 128+n for a signal, else 1. */
const failureExitCode = ({ code, signal }: typeof ExecErrorSchema.Type): number => {
  if (typeof code === "number") {
    return code;
  }
  if (code === "ENOENT") {
    return 127;
  }
  return typeof signal === "string" ? signalExitCode(signal) : 1;
};

// `notarytool log` can return a multi-megabyte developer log; keep the buffer
// well above it so a large log surfaces instead of killing the child.
const MAX_TOOL_BUFFER = 64 * 1024 * 1024;

export const runTool = (
  bin: string,
  args: readonly string[],
  extraEnv?: Record<string, string>,
): Effect.Effect<ExecResult> =>
  Effect.tryPromise({
    try: async (): Promise<ExecResult> => {
      // `env` replaces (not merges) the child env, so inherit process.env. Without a
      // caller's repository: xcodebuild resolves packages with git.
      const options = extraEnv
        ? {
            encoding: "utf8" as const,
            maxBuffer: MAX_TOOL_BUFFER,
            env: { ...withoutRepository(process.env), ...extraEnv },
          }
        : { encoding: "utf8" as const, maxBuffer: MAX_TOOL_BUFFER };
      const { stdout, stderr } = await execFileAsync(bin, [...args], options);
      return { exitCode: 0, stdout, stderr };
    },
    catch: (error: unknown): ExecResult => {
      const parsed = Schema.decodeUnknownSync(ExecErrorSchema, { onExcessProperty: "ignore" })(
        typeof error === "object" && error !== null ? error : {},
      );
      // eslint-disable-next-line eslint-js/no-restricted-syntax -- stdout legitimately empty when the tool fails fast, distinguished by exitCode
      const stdout = parsed.stdout ?? "";
      const exitCode = failureExitCode(parsed);
      const cause = abnormalCause(bin, error, parsed);
      const printed = parsed.stderr === "" ? undefined : parsed.stderr;
      return {
        exitCode,
        stdout,
        stderr:
          [printed, cause].filter((part) => part !== undefined).join("\n") ||
          `${bin} exited with code ${String(exitCode)}`,
      };
    },
  }).pipe(Effect.catch((error) => Effect.succeed(error)));

/** Best human-readable failure detail: the combined raw streams, else a stub. */
export const execFailureDetail = (result: ExecResult): string => {
  const combined = `${result.stdout}\n${result.stderr}`.trim();
  return combined.length > 0 ? combined : "no output";
};
