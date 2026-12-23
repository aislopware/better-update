import { it } from "@effect/vitest";
import { Effect } from "effect";
import { range } from "es-toolkit";

import { collectCursor, drainPages } from "./drain-cursor";

/** `total` rows (0, 1, 2, ...) served `limit` at a time; records the pages asked for. */
const numbered = (total: number, limit: number) => {
  const pages: number[] = [];
  const running = { now: 0, most: 0 };
  const fetchPage = (page: number) =>
    Effect.gen(function* () {
      pages.push(page);
      running.now += 1;
      running.most = Math.max(running.most, running.now);
      // Later pages answer first, so an order kept by luck would show.
      yield* Effect.promise(async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, Math.max(0, 10 - page));
        });
      });
      running.now -= 1;
      return {
        items: range(
          (page - 1) * limit,
          Math.max((page - 1) * limit, Math.min(total, page * limit)),
        ),
        total,
        page,
        limit,
      };
    });
  return { pages, running, fetchPage };
};

describe(drainPages, () => {
  it.effect("asks once when everything, or nothing, fits on the first page", () =>
    Effect.gen(function* () {
      const full = numbered(100, 100);
      expect(yield* drainPages(full.fetchPage)).toStrictEqual(range(100));
      expect(full.pages).toStrictEqual([1]);
      const empty = numbered(0, 100);
      expect(yield* drainPages(empty.fetchPage)).toStrictEqual([]);
      expect(empty.pages).toStrictEqual([1]);
    }),
  );

  it.effect("fetches the other pages together and keeps their order", () =>
    Effect.gen(function* () {
      const list = numbered(23, 3);
      expect(yield* drainPages(list.fetchPage)).toStrictEqual(range(23));
      expect([...list.pages].toSorted((left, right) => left - right)).toStrictEqual(range(1, 9));
      expect(list.running.most).toBe(5);
    }),
  );

  it.effect("stops at 100 pages", () =>
    Effect.gen(function* () {
      const list = numbered(500, 1);
      expect(yield* drainPages(list.fetchPage)).toStrictEqual(range(100));
      expect(Math.max(...list.pages)).toBe(100);
    }),
  );
});

/** `total` rows behind a cursor; the server gives at most 100 a request. */
const cursored = (total: number) => {
  const requests: { readonly limit: number; readonly cursor: string | undefined }[] = [];
  const fetchPage = (request: { readonly limit: number; readonly cursor: string | undefined }) =>
    Effect.sync(() => {
      requests.push(request);
      const start = Number(request.cursor ?? 0);
      const end = Math.min(total, start + Math.min(request.limit, 100));
      return { items: range(start, end), nextCursor: end < total ? String(end) : null };
    });
  return { requests, fetchPage };
};

describe(collectCursor, () => {
  it.effect("follows the cursor up to the asked number of rows", () =>
    Effect.gen(function* () {
      const list = cursored(500);
      expect(yield* collectCursor(250, list.fetchPage)).toStrictEqual({
        items: range(250),
        hasMore: true,
      });
      expect(list.requests).toStrictEqual([
        { limit: 100, cursor: undefined },
        { limit: 100, cursor: "100" },
        { limit: 50, cursor: "200" },
      ]);
    }),
  );

  it.effect("ends with a short last page", () =>
    Effect.gen(function* () {
      expect(yield* collectCursor(1000, cursored(130).fetchPage)).toStrictEqual({
        items: range(130),
        hasMore: false,
      });
    }),
  );

  it.effect("has nothing more when the limit is exactly what exists", () =>
    Effect.gen(function* () {
      const list = cursored(100);
      expect((yield* collectCursor(100, list.fetchPage)).hasMore).toBe(false);
      expect(list.requests).toHaveLength(1);
    }),
  );
});
