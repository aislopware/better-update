import { Effect } from "effect";
import { range } from "es-toolkit";

interface NumberedPage<Item> {
  readonly items: readonly Item[];
  readonly total: number;
  readonly page: number;
  readonly limit: number;
}

const MAX_PAGES = 100;
const PAGE_CONCURRENCY = 5;

/**
 * Drain a page-numbered list endpoint into a single array, in page order. Used
 * by CLI commands that need the full set, not a page slice. The first page says
 * how many there are, so the others are fetched a few at a time.
 */
export const drainPages = <Item, Err, Req>(
  fetchPage: (page: number) => Effect.Effect<NumberedPage<Item>, Err, Req>,
): Effect.Effect<readonly Item[], Err, Req> =>
  Effect.gen(function* () {
    const first = yield* fetchPage(1);
    // The response's own limit: the server may have lowered the requested one.
    const pageCount =
      first.limit > 0 ? Math.min(MAX_PAGES, Math.ceil(first.total / first.limit)) : 1;
    if (pageCount <= 1) {
      return first.items;
    }
    const rest = yield* Effect.forEach(range(2, pageCount + 1), (page) => fetchPage(page), {
      concurrency: PAGE_CONCURRENCY,
    });
    return [first, ...rest].flatMap((page) => page.items);
  });

interface CursorPage<Item> {
  readonly items: readonly Item[];
  readonly nextCursor: string | null;
}

/** The most rows the cursor-paged endpoints return for one request. */
const CURSOR_PAGE_SIZE = 100;

/**
 * Collect up to `limit` rows, newest first, from a cursor-paged list endpoint:
 * it returns at most 100 rows a request, whatever limit is asked for. `hasMore`
 * says that rows were left behind.
 */
export const collectCursor = <Item, Err, Req>(
  limit: number,
  fetchPage: (request: {
    readonly limit: number;
    readonly cursor: string | undefined;
  }) => Effect.Effect<CursorPage<Item>, Err, Req>,
): Effect.Effect<{ readonly items: readonly Item[]; readonly hasMore: boolean }, Err, Req> => {
  const loop = (
    collected: readonly Item[],
    cursor: string | undefined,
  ): Effect.Effect<{ readonly items: readonly Item[]; readonly hasMore: boolean }, Err, Req> =>
    fetchPage({ limit: Math.min(limit - collected.length, CURSOR_PAGE_SIZE), cursor }).pipe(
      Effect.flatMap((page) => {
        const items = [...collected, ...page.items];
        const { nextCursor } = page;
        // An empty page that still names a cursor would never end the loop.
        return nextCursor === null || page.items.length === 0 || items.length >= limit
          ? Effect.succeed({ items, hasMore: nextCursor !== null })
          : loop(items, nextCursor);
      }),
    );
  return loop([], undefined);
};
