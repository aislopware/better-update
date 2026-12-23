import type { AuthRequiredError } from "./exit-codes";

/** A refused or missing credential: exit 3, and the login retry in `runCommand`. */
export const isAuthError = (error: unknown): error is AuthRequiredError =>
  typeof error === "object" &&
  error !== null &&
  "_tag" in error &&
  error._tag === "AuthRequiredError";

/**
 * For `Effect.mapError` around an API call: wrap every failure except an auth
 * error, which must reach `runCommand` with its own tag to exit 3 and to offer
 * the login. The endpoint types do not list it (see services/api-client.ts).
 */
export const wrapUnlessAuthError =
  <Wrapped>(wrap: (cause: unknown) => Wrapped) =>
  (cause: unknown): AuthRequiredError | Wrapped =>
    isAuthError(cause) ? cause : wrap(cause);
