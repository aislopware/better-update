import { getApiError, getTypedApiError } from "@better-update/api-client";
import { Button } from "@better-update/ui/components/button";
import { Empty } from "@better-update/ui/components/empty";
import { LockIcon, WarningIcon } from "@phosphor-icons/react";

import { AuthClientError } from "../lib/auth-client";
import { fireAndForget } from "../lib/data-table";

// `getApiError` prefers the cause, which for a lost connection is only the
// browser's "Failed to fetch". The error's own message says what did not load.
const describeError = (error: unknown): string =>
  error instanceof AuthClientError ? error.message : getApiError(error);

interface QueryErrorStateProps {
  readonly error: unknown;
  readonly onRetry?: () => unknown;
  /** Inside a panel, which draws the frame already. */
  readonly isFrameless?: boolean;
}

/**
 * Settled-error surface for in-page queries. Forbidden (403) renders a
 * dead-end access message; every other failure renders the API message with
 * a retry action.
 */
export const QueryErrorState = ({ error, onRetry, isFrameless = false }: QueryErrorStateProps) => {
  const forbidden = getTypedApiError(error)?._tag === "Forbidden";
  return (
    <Empty
      className={isFrameless ? "rounded-none border-0 bg-transparent" : ""}
      icon={forbidden ? <LockIcon /> : <WarningIcon />}
      title={forbidden ? "You do not have access" : "Something went wrong"}
      description={
        forbidden
          ? "You do not have permission to view this content. Ask an organization admin to grant you access."
          : describeError(error)
      }
      contents={
        !forbidden && onRetry ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              const result = onRetry();
              if (result instanceof Promise) {
                fireAndForget(result);
              }
            }}
          >
            {" "}
            Try again{" "}
          </Button>
        ) : null
      }
    />
  );
};
