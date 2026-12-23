import { it } from "@effect/vitest";
import { Effect } from "effect";

import type { RequestContext } from "@expo/apple-utils";

import { listReviews } from "./customer-reviews";

const ctx = { token: "test-jwt" } as RequestContext;
const NEXT = "https://api.appstoreconnect.apple.com/v1/apps/app-1/customerReviews?cursor=NEXT";

const review = (id: string, responseId?: string) => ({
  type: "customerReviews",
  id,
  attributes: {
    rating: 5,
    title: "Great",
    reviewerNickname: "tester",
    territory: "USA",
    createdDate: "2026-01-01T00:00:00Z",
  },
  relationships: {
    response: responseId === undefined ? { links: {} } : { data: { id: responseId } },
  },
});

const page = (prefix: string, count: number, next?: string) => ({
  data: Array.from({ length: count }, (_, index) => review(`${prefix}${String(index)}`)),
  links: { self: "https://api.appstoreconnect.apple.com", ...(next === undefined ? {} : { next }) },
});

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const input = { rating: undefined, territory: undefined, limit: 50 };

describe(listReviews, () => {
  it.effect("reads one page when it holds the limit", () =>
    Effect.gen(function* () {
      fetchMock.mockResolvedValue(Response.json(page("r", 30, NEXT)));
      const reviews = yield* listReviews(ctx, "app-1", {
        rating: 4,
        territory: "USA",
        limit: 20,
      });
      expect(reviews).toHaveLength(20);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const url = new URL(fetchMock.mock.calls[0]?.[0] ?? "");
      expect(url.pathname).toBe("/v1/apps/app-1/customerReviews");
      expect(Object.fromEntries(url.searchParams)).toStrictEqual({
        limit: "20",
        sort: "-createdDate",
        include: "response",
        "filter[rating]": "4",
        "filter[territory]": "USA",
      });
    }),
  );

  it.effect("splits a limit above Apple's page maximum over several pages", () =>
    Effect.gen(function* () {
      fetchMock
        .mockResolvedValueOnce(Response.json(page("a", 200, NEXT)))
        .mockResolvedValueOnce(Response.json(page("b", 200, NEXT)));
      const reviews = yield* listReviews(ctx, "app-1", { ...input, limit: 250 });
      expect(reviews).toHaveLength(250);
      expect(reviews.at(-1)?.id).toBe("b49");
      expect(new URL(fetchMock.mock.calls[0]?.[0] ?? "").searchParams.get("limit")).toBe("200");
      expect(fetchMock.mock.calls.map(([url]) => url).slice(1)).toStrictEqual([NEXT]);
    }),
  );

  it.effect("joins each review with the state of its response", () =>
    Effect.gen(function* () {
      fetchMock.mockResolvedValue(
        Response.json({
          data: [review("r1", "resp-1"), review("r2")],
          included: [
            { type: "customerReviewResponses", id: "resp-1", attributes: { state: "PUBLISHED" } },
          ],
          links: {},
        }),
      );
      const reviews = yield* listReviews(ctx, "app-1", input);
      expect(reviews.map((item) => item.responseState)).toStrictEqual(["PUBLISHED", null]);
    }),
  );
});
