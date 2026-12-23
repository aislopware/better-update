import { HttpClientError, HttpClientRequest } from "effect/http";

import {
  canSendAgain,
  explainApiFailure,
  explainTransportFailure,
  isRepeatable,
} from "./transport-failure";

const failure = (method: "GET" | "POST", code: string, message: string) =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({
      request: HttpClientRequest.make(method)("https://api.example.com/api/me"),
      cause: Object.assign(new TypeError(message), { code }),
    }),
  });

describe(canSendAgain, () => {
  it.each([
    ["GET", "ECONNRESET", true],
    ["GET", "ECONNREFUSED", true],
    ["GET", "CERT_HAS_EXPIRED", false],
    ["POST", "ECONNREFUSED", true],
    ["POST", "ENOTFOUND", true],
    ["POST", "EAI_AGAIN", true],
    ["POST", "ECONNRESET", false],
    ["POST", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", false],
  ] as const)("%s after %s: %s", (method, code, expected) => {
    expect(canSendAgain(failure(method, code, "example"))).toBe(expected);
  });
});

describe(isRepeatable, () => {
  it.each([
    ["GET", "/api/webhooks", true],
    ["POST", "/api/webhooks", false],
    ["POST", "/api/updates", false],
    ["POST", "/api/builds", true],
    ["DELETE", "/api/builds", false],
    ["POST", "/api/builds/build-1/complete", true],
    ["POST", "/api/builds/build-1/debug-artifacts/complete", true],
    ["POST", "/api/updates/update-1/sourcemap/complete", true],
    ["POST", "/api/updates/update-1/rollout/complete", false],
    ["POST", "/api/projects/project-1/submissions", false],
    // Its reservation gets a random key, so a late first request would replace the second one's.
    ["POST", "/api/builds/build-1/sparkle-deltas", false],
  ])("%s %s: %s", (method, path, expected) => {
    expect(isRepeatable({ method, url: `https://api.example.com${path}` })).toBe(expected);
  });
});

describe(explainTransportFailure, () => {
  it("adds the code and the message of the cause, without Bun's advice on fetch()", () => {
    const error = failure(
      "GET",
      "ECONNRESET",
      "ECONNRESET: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()",
    );
    expect(explainTransportFailure(error).message).toBe(
      "Transport: ECONNRESET: The socket connection was closed unexpectedly (GET https://api.example.com/api/me)",
    );
  });

  it("names a code that the message leaves out", () => {
    const error = failure("GET", "DEPTH_ZERO_SELF_SIGNED_CERT", "self signed certificate");
    expect(explainTransportFailure(error).message).toContain(
      "DEPTH_ZERO_SELF_SIGNED_CERT: self signed certificate",
    );
  });
});

describe(explainApiFailure, () => {
  it.each([
    ["POST", "ECONNRESET", true],
    ["POST", "ECONNREFUSED", false],
    ["POST", "CERT_HAS_EXPIRED", false],
    ["GET", "ECONNRESET", false],
  ] as const)("%s after %s says it may have been applied: %s", (method, code, expected) => {
    const { message } = explainApiFailure(failure(method, code, "example"));
    expect(message.includes("may have applied this change")).toBe(expected);
    expect(message).toContain(`${code}: example`);
  });
});
