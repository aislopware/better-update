import { env } from "cloudflare:workers";

import { createAuth } from "../../src/auth";
import { incomingRequest } from "../helpers/incoming-request";

/** A rate-limit binding that records its keys and answers `success`. */
const fakeLimiter = (success = true) => {
  const keys: string[] = [];
  return {
    keys,
    binding: {
      limit: async ({ key }: RateLimitOptions) => {
        keys.push(key);
        return { success };
      },
    } satisfies RateLimit,
  };
};

const send = async (
  path: string,
  bindings: Partial<Pick<Env, "AUTH_RATE_LIMIT_GENERAL" | "AUTH_RATE_LIMIT_STRICT">>,
  init: RequestInit = {},
) => {
  // Without TEST_MODE, as deployed. The local simulator counts per address too,
  // so each test passes its own bindings.
  const auth = createAuth({ ...env, TEST_MODE: "false", ...bindings });
  return auth.handler(
    incomingRequest(`http://localhost/api/auth${path}`, {
      ...init,
      headers: {
        "cf-connecting-ip": "203.0.113.7",
        origin: "http://localhost",
        "content-type": "application/json",
        ...(init.headers as Record<string, string> | undefined),
      },
    }),
  );
};

describe("rate limits on /api/auth", () => {
  it.each([
    ["/sign-in/social", "POST"],
    ["/sign-up/email", "POST"],
    ["/one-time-token/verify", "POST"],
    ["/passkey/verify-authentication", "POST"],
  ])("count %s in the strict tier", async (path, method) => {
    const general = fakeLimiter();
    const strict = fakeLimiter();

    await send(
      path,
      { AUTH_RATE_LIMIT_GENERAL: general.binding, AUTH_RATE_LIMIT_STRICT: strict.binding },
      { method, body: "{}" },
    );

    expect(strict.keys).toStrictEqual([`203.0.113.7|${path}`]);
    expect(general.keys).toStrictEqual([]);
  });

  it.each(["/get-session", "/organization/list", "/callback/github"])(
    "count %s in the general tier",
    async (path) => {
      const general = fakeLimiter();
      const strict = fakeLimiter();

      await send(path, {
        AUTH_RATE_LIMIT_GENERAL: general.binding,
        AUTH_RATE_LIMIT_STRICT: strict.binding,
      });

      expect(general.keys).toStrictEqual([`203.0.113.7|${path}`]);
      expect(strict.keys).toStrictEqual([]);
    },
  );

  it("refuse with 429 and a retry time", async () => {
    const response = await send("/get-session", {
      AUTH_RATE_LIMIT_GENERAL: fakeLimiter(false).binding,
    });

    expect(response.status).toBe(429);
    expect(response.headers.get("x-retry-after")).toBe("10");
  });

  it("keep two addresses apart", async () => {
    const general = fakeLimiter();
    const bindings = { AUTH_RATE_LIMIT_GENERAL: general.binding };

    await send("/get-session", bindings);
    await send("/get-session", bindings, { headers: { "cf-connecting-ip": "203.0.113.8" } });

    expect(new Set(general.keys).size).toBe(2);
  });

  it("are declared as bindings that count", async () => {
    // More than the strict tier takes in the two windows this can straddle.
    const responses = await Promise.all(
      Array.from({ length: 50 }, async () =>
        send(
          "/one-time-token/verify",
          {},
          { method: "POST", body: "{}", headers: { "cf-connecting-ip": "203.0.113.99" } },
        ),
      ),
    );

    const refused = responses.filter((response) => response.status === 429);
    expect(refused.length).toBeGreaterThanOrEqual(10);
    expect(refused.length).toBeLessThanOrEqual(30);
  });
});
