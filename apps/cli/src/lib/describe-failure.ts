import { formatCause } from "./format-error";

/** The remediation an error carries (`MissingCredentialsError` and friends), if any. */
export const failureHint = (cause: unknown): string | undefined =>
  typeof cause === "object" && cause !== null && "hint" in cause && typeof cause.hint === "string"
    ? cause.hint
    : undefined;

/** Message plus hint, for a failure printed outside the command error boundary. */
export const describeFailure = (cause: unknown): string => {
  const hint = failureHint(cause);
  return hint === undefined ? formatCause(cause) : `${formatCause(cause)}\n${hint}`;
};
