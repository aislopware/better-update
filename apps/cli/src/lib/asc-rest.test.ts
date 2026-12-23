import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import type { RequestContext } from "@expo/apple-utils";

import { AppleConnectError } from "./apple-asc-connect";
import { ascRequest, collectAscPages, createAscResource, patchAscResource } from "./asc-rest";

import type { FetchFn } from "./asc-build-upload-parse";

const ctx = { token: "test-jwt" } as RequestContext;
const step = "test-step";

interface Sent {
  readonly url: string;
  readonly method: string | undefined;
  readonly body: unknown;
}

const recordingFetch = (respond: (url: string) => Response) => {
  const sent: Sent[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    sent.push({
      url,
      method: init?.method,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    return respond(url);
  };
  return { sent, fetchFn };
};

describe(patchAscResource, () => {
  it.effect("sends the given attributes and nothing else", () =>
    Effect.gen(function* () {
      const { sent, fetchFn } = recordingFetch(() => Response.json({ data: { id: "w1" } }));
      yield* patchAscResource({
        ctx,
        fetchFn,
        step,
        type: "widgets",
        id: "w1",
        attributes: { name: "New" },
      });
      expect(sent).toStrictEqual([
        {
          url: "https://api.appstoreconnect.apple.com/v1/widgets/w1",
          method: "PATCH",
          body: { data: { type: "widgets", id: "w1", attributes: { name: "New" } } },
        },
      ]);
    }),
  );
});

describe(createAscResource, () => {
  it.effect("returns the new id", () =>
    Effect.gen(function* () {
      const { fetchFn } = recordingFetch(() =>
        Response.json({ data: { type: "widgets", id: "w2" } }, { status: 201 }),
      );
      expect(yield* createAscResource({ ctx, fetchFn, step, type: "widgets" })).toBe("w2");
    }),
  );
});

describe(ascRequest, () => {
  const failWith = (response: Response, context = ctx) =>
    ascRequest({
      ctx: context,
      step,
      url: "/v1/widgets",
      schema: Schema.Struct({ data: Schema.Array(Schema.Unknown) }),
      fetchFn: async () => response,
    }).pipe(Effect.flip);

  it.effect("carries Apple's error detail and the status", () =>
    Effect.gen(function* () {
      const error = yield* failWith(
        Response.json({ errors: [{ detail: "Not yours" }] }, { status: 403 }),
      );
      expect(error).toBeInstanceOf(AppleConnectError);
      expect(error).toMatchObject({
        step,
        status: 403,
        message: "App Store Connect returned 403: Not yours",
      });
    }),
  );

  it.effect("names the status of an error page that is not JSON", () =>
    Effect.gen(function* () {
      const error = yield* failWith(new Response("<html>Bad gateway</html>", { status: 502 }));
      expect(error.message).toContain("returned 502");
    }),
  );

  it.effect("fails on a body of another shape", () =>
    Effect.gen(function* () {
      expect((yield* failWith(Response.json({}))).message).toContain("unexpected response shape");
    }),
  );

  it.effect("fails for a session without a token", () =>
    Effect.gen(function* () {
      const error = yield* failWith(Response.json({ data: [] }), {});
      expect(error.message).toContain("App Store Connect API key");
    }),
  );
});

describe(collectAscPages, () => {
  it.effect("gives up on an endless chain of pages without rows", () =>
    Effect.gen(function* () {
      const next = "https://api.appstoreconnect.apple.com/v1/widgets?cursor=again";
      const { sent, fetchFn } = recordingFetch(() => Response.json({ links: { next } }));
      const rows = yield* collectAscPages({
        ctx,
        fetchFn,
        step,
        url: "/v1/widgets",
        schema: Schema.Struct({ links: Schema.optional(Schema.Struct({ next: Schema.String })) }),
        rowsOf: () => [],
        limit: 5,
      });
      expect(rows).toStrictEqual([]);
      expect(sent).toHaveLength(50);
    }),
  );
});
