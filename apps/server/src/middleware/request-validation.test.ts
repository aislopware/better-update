import { RequestValidation } from "@better-update/api";
import { safeJsonParse } from "@better-update/safe-json";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

import { ErrorFormatMiddlewareLive } from "./error-format";
import { RequestValidationLive } from "./request-validation";

class TestApi extends HttpApi.make("test-api")
  .add(
    HttpApiGroup.make("things").add(
      HttpApiEndpoint.get("read", "/things/:id", {
        params: { id: Schema.String.check(Schema.isMaxLength(8)) },
        query: { limit: Schema.optional(Schema.FiniteFromString) },
        success: Schema.Struct({ size: Schema.Number }),
      }),
      HttpApiEndpoint.post("create", "/things", {
        payload: Schema.Struct({
          secret: Schema.String.check(Schema.isMaxLength(4)),
          files: Schema.Array(Schema.Struct({ hash: Schema.String })),
          target: Schema.optional(
            Schema.Union(
              ["a", "b", "c", "d", "e", "f", "g"].map((key) =>
                Schema.Struct({ [key]: Schema.String }),
              ),
            ),
          ),
        }),
        success: Schema.Struct({ size: Schema.Number }),
      }),
    ),
  )
  .middleware(RequestValidation) {}

const ThingsLive = HttpApiBuilder.group(TestApi, "things", (handlers) =>
  handlers
    // Not what the contract promises, so encoding the response fails.
    .handle("read", () => Effect.succeed({ size: "large" as unknown as number }))
    .handle("create", () => Effect.succeed({ size: 1 })),
);

const { handler } = HttpRouter.toWebHandler(
  Layer.mergeAll(
    HttpApiBuilder.layer(TestApi).pipe(
      Layer.provide(ThingsLive),
      Layer.provide(RequestValidationLive),
    ),
    ErrorFormatMiddlewareLive,
  ).pipe(Layer.provideMerge(HttpServer.layerServices)),
  { disableLogger: true },
);

const send = async (path: string, body?: string) => {
  const response = await handler(
    new Request(
      `http://localhost${path}`,
      body === undefined
        ? {}
        : { method: "POST", headers: { "content-type": "application/json" }, body },
    ),
  );
  return { status: response.status, body: safeJsonParse(await response.text()) };
};

const badRequest = (message: string) => ({
  status: 400,
  body: { _tag: "BadRequest", code: "BAD_REQUEST", message },
});

describe("request validation", () => {
  it("names the field of an invalid body", async () => {
    await expect(
      send("/things", JSON.stringify({ secret: "abc", files: [{ hash: "a" }, { hash: 1 }] })),
    ).resolves.toStrictEqual(badRequest("Invalid request body: files.1.hash: Expected string"));
  });

  it("names the field of an invalid path or query", async () => {
    await expect(send("/things/far-too-long")).resolves.toStrictEqual(
      badRequest("Invalid request path: id: Expected a value with a length of at most 8"),
    );
    await expect(send("/things/a?limit=abc")).resolves.toMatchObject({
      status: 400,
      body: { message: expect.stringContaining("Invalid request query: limit: ") },
    });
  });

  it("explains a body that is not JSON", async () => {
    await expect(send("/things", "{")).resolves.toStrictEqual(
      badRequest("Invalid request body: Expected a valid JSON body"),
    );
  });

  it("never repeats a submitted value", async () => {
    const { body } = await send("/things", JSON.stringify({ secret: "hunter2", files: [] }));
    expect(body).toMatchObject({ message: expect.stringContaining("secret: ") });
    expect(JSON.stringify(body)).not.toContain("hunter2");
  });

  it("caps the issues of a union that nothing matches", async () => {
    const { body } = await send(
      "/things",
      JSON.stringify({ secret: "abc", files: [], target: {} }),
    );
    expect(body).toMatchObject({ message: expect.stringMatching(/; and 2 more$/u) });
  });

  it("does not blame the caller for a response that breaks the contract", async () => {
    await expect(send("/things/a")).resolves.toMatchObject({ status: 500 });
  });
});
