import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";

import { pascalToUpperSnake, rewriteErrorResponse } from "./error-format";

// ── pascalToUpperSnake ────────────────────────────────────────────

describe(pascalToUpperSnake, () => {
  it.each([
    ["Unauthorized", "UNAUTHORIZED"],
    ["Forbidden", "FORBIDDEN"],
    ["NotFound", "NOT_FOUND"],
    ["BadRequest", "BAD_REQUEST"],
    ["Conflict", "CONFLICT"],
  ])("%s → %s", (input, expected) => {
    expect(pascalToUpperSnake(input)).toBe(expected);
  });
});

// ── helpers ───────────────────────────────────────────────────────

const run = async (response: HttpServerResponse.HttpServerResponse) =>
  Effect.runPromise(rewriteErrorResponse(response));

const parseBody = (response: HttpServerResponse.HttpServerResponse) => {
  if (response.body._tag !== "Uint8Array") {
    return null;
  }
  return JSON.parse(new TextDecoder().decode(response.body.body)) as Record<string, unknown>;
};

// ── rewriteErrorResponse ──────────────────────────────────────────

describe(rewriteErrorResponse, () => {
  it("passes through success responses untouched", async () => {
    const original = HttpServerResponse.jsonUnsafe({ data: "ok" }, { status: 200 });
    const result = await run(original);
    expect(result.status).toBe(200);
    expect(parseBody(result)).toStrictEqual({ data: "ok" });
  });

  it("transforms TaggedError to { _tag, code, message }", async () => {
    const original = HttpServerResponse.jsonUnsafe(
      { _tag: "Unauthorized", message: "Invalid session" },
      { status: 401 },
    );
    const result = await run(original);
    expect(result.status).toBe(401);
    expect(parseBody(result)).toStrictEqual({
      _tag: "Unauthorized",
      code: "UNAUTHORIZED",
      message: "Invalid session",
    });
  });

  it("transforms multi-word PascalCase tag", async () => {
    const original = HttpServerResponse.jsonUnsafe(
      { _tag: "BadRequest", message: "Invalid request" },
      { status: 400 },
    );
    const result = await run(original);
    expect(parseBody(result)).toStrictEqual({
      _tag: "BadRequest",
      code: "BAD_REQUEST",
      message: "Invalid request",
    });
  });

  it("passes through error responses without _tag", async () => {
    const original = HttpServerResponse.jsonUnsafe(
      { error: "something went wrong" },
      { status: 500 },
    );
    const result = await run(original);
    expect(parseBody(result)).toStrictEqual({ error: "something went wrong" });
  });

  it("provides default message when missing", async () => {
    const original = HttpServerResponse.jsonUnsafe({ _tag: "NotFound" }, { status: 404 });
    const result = await run(original);
    expect(parseBody(result)).toStrictEqual({
      _tag: "NotFound",
      code: "NOT_FOUND",
      message: "An error occurred",
    });
  });
});
