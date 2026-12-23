import { authRateLimit } from "./rate-limit";

import type { AuthRateLimitBindings } from "./rate-limit";

const STRICT = { window: 10, max: 20 };
const GENERAL = { window: 10, max: 100 };
const ALLOWED = { allowed: true, retryAfter: null };

const limiter = (limit: RateLimit["limit"]): RateLimit => ({ limit });

const consume = async (
  bindings: AuthRateLimitBindings,
  key = "203.0.113.7|/get-session",
  rule = GENERAL,
) => authRateLimit(bindings).customStorage.consume(key, rule);

describe(authRateLimit, () => {
  // One log line a minute per isolate, so each test starts a minute later.
  let now = Date.parse("2026-01-01T00:00:00Z");
  const warn = vi.spyOn(console, "warn").mockReturnValue();

  beforeEach(() => {
    vi.useFakeTimers();
    now += 60_000;
    vi.setSystemTime(now);
    warn.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks the binding of the matched tier", async () => {
    const general = vi.fn<RateLimit["limit"]>().mockResolvedValue({ success: true });
    const strict = vi.fn<RateLimit["limit"]>().mockResolvedValue({ success: false });
    const bindings = {
      AUTH_RATE_LIMIT_GENERAL: limiter(general),
      AUTH_RATE_LIMIT_STRICT: limiter(strict),
    };

    await expect(consume(bindings)).resolves.toStrictEqual(ALLOWED);
    await expect(consume(bindings, "203.0.113.7|/sign-in/social", STRICT)).resolves.toStrictEqual({
      allowed: false,
      retryAfter: 10,
    });
    expect(general).toHaveBeenCalledExactlyOnceWith({ key: "203.0.113.7|/get-session" });
    expect(strict).toHaveBeenCalledExactlyOnceWith({ key: "203.0.113.7|/sign-in/social" });
  });

  it("allows the request when the tier has no binding", async () => {
    await expect(consume({})).resolves.toStrictEqual(ALLOWED);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("no general binding"));
  });

  it("allows the request when the binding throws", async () => {
    const broken = limiter(async () => {
      throw new Error("limiter down");
    });

    await expect(consume({ AUTH_RATE_LIMIT_GENERAL: broken })).resolves.toStrictEqual(ALLOWED);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("limiter down"));
  });

  it("does not count requests without an address, which would share one counter", async () => {
    const general = vi.fn<RateLimit["limit"]>().mockResolvedValue({ success: false });

    await expect(
      consume({ AUTH_RATE_LIMIT_GENERAL: limiter(general) }, "no-trusted-ip|/get-session"),
    ).resolves.toStrictEqual(ALLOWED);
    expect(general).not.toHaveBeenCalled();
  });

  it("logs a skipped limit once a minute", async () => {
    await consume({});
    await consume({});
    expect(warn).toHaveBeenCalledTimes(1);

    vi.setSystemTime(now + 60_000);
    now += 60_000;
    await consume({});
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
