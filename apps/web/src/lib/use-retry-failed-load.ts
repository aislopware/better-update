import { useMountEffect } from "@better-update/react-hooks";
import { useQueryClient, useQueryErrorResetBoundary } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";

import type { QueryClient } from "@tanstack/react-query";

/**
 * A suspense query that failed without data keeps throwing its cached error for
 * as long as it stays in the cache, on a later visit too. It has no observer, so
 * it counts as inactive; a query that a mounted page still shows does not.
 */
const removeFailedQueries = (queryClient: QueryClient): void => {
  queryClient.removeQueries({
    type: "inactive",
    predicate: ({ state }) => state.status === "error" && state.data === undefined,
  });
};

/**
 * For an error screen: returns the action of its "Try again" button. Resetting
 * the React boundary alone renders the same cached error again, so this drops
 * the failed queries and runs the routes' `beforeLoad` once more.
 */
export const useRetryFailedLoad = (): (() => Promise<void>) => {
  const queryClient = useQueryClient();
  const router = useRouter();
  const { reset } = useQueryErrorResetBoundary();

  // Also without a click, so that leaving this page and coming back asks again.
  useMountEffect(() => {
    removeFailedQueries(queryClient);
  });

  return async () => {
    removeFailedQueries(queryClient);
    reset();
    await router.invalidate();
  };
};
