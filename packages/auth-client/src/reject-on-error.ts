interface AuthClientErrorBody {
  readonly message?: string | undefined;
  readonly code?: string | undefined;
  readonly status?: number | undefined;
}

const SESSION_NOT_FRESH = "SESSION_NOT_FRESH";

/** A failed auth call. Keeps the code and status, for callers that react to one. */
export class AuthClientError extends Error {
  public override readonly name = "AuthClientError";
  public readonly code: string | undefined;
  public readonly status: number | undefined;

  public constructor(body: AuthClientErrorBody, fallbackMessage: string, options?: ErrorOptions) {
    // The server's own text for it is only "Session is not fresh".
    super(
      body.code === SESSION_NOT_FRESH
        ? "You signed in more than a day ago. Sign in again to do this."
        : (body.message ?? fallbackMessage),
      options,
    );
    this.code = body.code;
    this.status = body.status;
  }

  /** Whether the same call may succeed a moment later. */
  public get isTransient(): boolean {
    return this.status === undefined || this.status === 429 || this.status >= 500;
  }
}

/**
 * The server refused because the sign-in is more than a day old. A session lasts
 * a week, so no retry helps: only signing in again does.
 */
export const isSessionNotFreshError = (error: unknown): boolean =>
  error instanceof AuthClientError && error.code === SESSION_NOT_FRESH;

/**
 * Converts an authClient-style `{ data, error }` response into a rejected
 * promise when `error` is present. The client resolves on an HTTP error, while
 * React Query's queries and mutations signal one via rejected promises, so this
 * is a deliberate boundary between functional Effect code and react-query.
 *
 * The client itself rejects when no answer came at all, such as on a lost
 * connection. That becomes an `AuthClientError` without a status.
 */
export const rejectOnAuthClientError = async <
  TResult extends { error: AuthClientErrorBody | null | undefined },
>(
  promise: Promise<TResult>,
  fallbackMessage: string,
): Promise<TResult> => {
  /* eslint-disable functional/no-throw-statements, functional/no-promise-reject -- react-query signals errors via rejected promises; this is the one authorized throw site for authClient responses */
  const result = await promise.catch((error: unknown) => {
    throw new AuthClientError({}, fallbackMessage, { cause: error });
  });
  if (result.error) {
    throw new AuthClientError(result.error, fallbackMessage);
  }
  /* eslint-enable functional/no-throw-statements, functional/no-promise-reject */
  return result;
};
