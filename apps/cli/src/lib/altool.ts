/**
 * Thin wrapper around `xcrun altool` for App Store delivery: run it without
 * throwing (failures come back as an {@link ExecResult} with a non-zero exit), and
 * extract the real failure reason from altool's `--output-format xml` output.
 */
import { runTool } from "./exec-tool";

import type { ExecResult } from "./exec-tool";

export const runAltool = (args: readonly string[], extraEnv?: Record<string, string>) =>
  runTool("xcrun", ["altool", ...args], extraEnv);

const unescapeXml = (value: string): string =>
  value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");

/**
 * altool with `--output-format xml` writes the real failure detail to a stdout
 * plist (`product-errors`), leaving stderr with only a generic
 * "UPLOAD FAILED … ExitFailure (N)" banner. Pull the human-readable messages so
 * the surfaced error names the actual cause (asset validation, export compliance,
 * a duplicate build number, a missing app record…).
 */
export const extractAltoolErrors = (xml: string): readonly string[] =>
  [...xml.matchAll(/<key>message<\/key>\s*<string>(?<message>[\s\S]*?)<\/string>/gu)].flatMap(
    (match) => {
      const message = match.groups?.["message"];
      return message === undefined ? [] : [unescapeXml(message).trim()];
    },
  );

/**
 * Whether an altool failure means "this exact build is already on App Store
 * Connect" — a benign, recoverable condition when a prior submit uploaded the
 * binary but its follow-up metadata step failed. Apple phrases the duplicate two
 * ways: the generic 409 ("…value that has already been used") and the delivery
 * banner ("Redundant Binary Upload…"). Recognizing it lets submit skip to the
 * metadata step instead of dead-ending on a build it can never re-upload.
 */
export const isDuplicateBuildUpload = (detail: string): boolean =>
  /already been used/iu.test(detail) || /redundant binary upload/iu.test(detail);

/** Best human-readable altool failure detail: parsed product-errors, else raw streams. */
export const altoolFailureDetail = (result: ExecResult): string => {
  const messages = extractAltoolErrors(result.stdout);
  if (messages.length > 0) {
    return messages.join("; ");
  }
  const combined = `${result.stdout}\n${result.stderr}`.trim();
  return combined.length > 0 ? combined : "no output";
};
