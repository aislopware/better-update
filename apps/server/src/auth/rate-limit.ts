import type { BetterAuthRateLimitOptions } from "better-auth";

import { structuredLog } from "../middleware/logging";

// Better Auth's own counters do not fit a Worker: memory is per isolate, and KV
// takes one write per second per key. Two Workers rate-limit bindings count
// instead. A binding has one fixed limit, so there is one per tier, and the
// numbers here must match the bindings in cloudflare.config.ts (Node loads that
// file, so it cannot import them).
const GENERAL_RULE = { window: 10, max: 100 } as const;
const STRICT_RULE = { window: 10, max: 20 } as const;

/** What Better Auth puts in the key in place of an address it could not resolve. */
const NO_ADDRESS_KEY = "no-trusted-ip";

const LOG_INTERVAL_MS = 60_000;

export interface AuthRateLimitBindings {
  readonly AUTH_RATE_LIMIT_GENERAL?: RateLimit | undefined;
  readonly AUTH_RATE_LIMIT_STRICT?: RateLimit | undefined;
}

// One entry per isolate: a broken limiter would otherwise log on every request.
const lastLog = new Map<"skipped", number>();

const logSkipped = (reason: string): void => {
  const now = Date.now();
  if (now - (lastLog.get("skipped") ?? Number.NEGATIVE_INFINITY) < LOG_INTERVAL_MS) {
    return;
  }
  lastLog.set("skipped", now);
  structuredLog("warn", "Auth rate limit not applied", { reason });
};

const ALLOWED = { allowed: true, retryAfter: null } as const;

/**
 * The `rateLimit` option for `/api/auth/*`. Every failure lets the request
 * through: a limiter fault must not lock anyone out of signing in.
 */
export const authRateLimit = (bindings: AuthRateLimitBindings) =>
  ({
    ...GENERAL_RULE,
    // Named here also because Better Auth has a built-in rule of 3 sign-ins per
    // 10 seconds, too tight for an office behind one address.
    customRules: {
      "/sign-in/*": STRICT_RULE,
      "/sign-up/*": STRICT_RULE,
      "/one-time-token/*": STRICT_RULE,
      "/passkey/*": STRICT_RULE,
    },
    customStorage: {
      consume: async (key, rule) => {
        // Without an address every client would share one counter per path.
        if (key.startsWith(NO_ADDRESS_KEY)) {
          logSkipped("no client address");
          return ALLOWED;
        }
        const strict = rule.max === STRICT_RULE.max;
        const binding = strict ? bindings.AUTH_RATE_LIMIT_STRICT : bindings.AUTH_RATE_LIMIT_GENERAL;
        if (!binding) {
          logSkipped(`no ${strict ? "strict" : "general"} binding`);
          return ALLOWED;
        }
        // eslint-disable-next-line functional/no-try-statements -- fail open when the binding throws
        try {
          const { success } = await binding.limit({ key });
          return success
            ? ALLOWED
            : { allowed: false, retryAfter: strict ? STRICT_RULE.window : GENERAL_RULE.window };
        } catch (error) {
          logSkipped(error instanceof Error ? error.message : String(error));
          return ALLOWED;
        }
      },
    },
  }) satisfies BetterAuthRateLimitOptions;
