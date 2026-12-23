import { Navigate } from "@tanstack/react-router";

import { IN_PLACE } from "./use-search-navigate";

/**
 * Moves the URL to the last page that exists when it names one past the end:
 * the last row of the last page was deleted, or the link is older than the list.
 * The server answers such a page with no rows, so the footer alone cannot fix it.
 *
 * It waits for the query to settle: the previous page's rows, or a cached answer
 * still being refetched, do not say how many pages there are now. And it replaces
 * the history entry, because Back must not return to a page that is not there.
 */
export const PageOverflowRedirect = ({
  page,
  safePage,
  isFetching,
  isPlaceholderData,
}: {
  /** The page in the URL, as the query asked for it. */
  readonly page: number;
  /** The same page clamped by `computePagination`. */
  readonly safePage: number;
  readonly isFetching: boolean;
  readonly isPlaceholderData: boolean;
}) =>
  page > safePage && !isFetching && !isPlaceholderData ? (
    <Navigate
      to={IN_PLACE.to}
      resetScroll={IN_PLACE.resetScroll}
      replace
      search={(prev) => ({ ...prev, page: safePage })}
    />
  ) : null;
