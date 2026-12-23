// Workers KV rejects an `expirationTtl` below 60 seconds.
const KV_MIN_EXPIRATION_TTL_SECONDS = 60;

// Workers KV rejects a longer key and one with half a surrogate pair, and a token
// somebody sends becomes part of one.
const KV_MAX_KEY_BYTES = 512;

const isStorableKey = (key: string): boolean =>
  key.isWellFormed() && new TextEncoder().encode(key).byteLength <= KV_MAX_KEY_BYTES;

// KV takes one write per second per key and rejects a faster one with a 429.
// Better Auth rewrites the same session keys on every change of a session, so
// two changes in a row (switching organization, then deleting it) can meet it.
// Requests that arrive together all renew the same session, so the wait is
// random: with a fixed one the rejected writes would only collide again.
const KV_RETRY_AFTER_MS = 1000;
const KV_RETRY_JITTER_MS = 500;
const KV_RETRIES = 2;

const isKvRateLimited = (error: unknown): boolean =>
  error instanceof Error && error.message.includes("429");

const sleep = async (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/** Every other error, and a write still rejected after the retries, goes to the caller. */
const retryRateLimited = async (
  write: () => Promise<void>,
  retries: number = KV_RETRIES,
): Promise<void> => {
  // eslint-disable-next-line functional/no-try-statements -- KV reports its write limit by rejecting
  try {
    await write();
  } catch (error) {
    if (retries === 0 || !isKvRateLimited(error)) {
      // eslint-disable-next-line functional/no-throw-statements, functional/no-promise-reject -- rethrow
      throw error;
    }
    await sleep(KV_RETRY_AFTER_MS + Math.random() * KV_RETRY_JITTER_MS);
    await retryRateLimited(write, retries - 1);
  }
};

/**
 * Better Auth's secondary storage (sessions, cookie cache, verification values)
 * backed by Workers KV.
 *
 * KV has no atomic read-modify-write, so `getAndDelete` is the same
 * read-then-write Better Auth composed itself before 1.7 asked storage for it.
 *
 * A key that KV rejects was never stored, so reading or deleting it finds
 * nothing. Writing one still fails: a lost write must not look like a saved one.
 */
export const createKvSecondaryStorage = (kv: KVNamespace) => ({
  get: async (key: string) => (isStorableKey(key) ? kv.get(key) : null),
  set: async (key: string, value: string, ttl?: number) => {
    // Better Auth passes the remaining lifetime, down to 0 in the last second.
    // Sessions, session lists and verification values carry their own
    // `expiresAt`, so keeping a short-lived key longer extends nothing, while a
    // rejected write fails the sign-out it belongs to.
    const options =
      ttl === undefined
        ? undefined
        : { expirationTtl: Math.max(ttl, KV_MIN_EXPIRATION_TTL_SECONDS) };
    await retryRateLimited(async () => kv.put(key, value, options));
  },
  // A delete is a write too, and a sign-out that loses it leaves the session alive.
  delete: async (key: string) => {
    if (isStorableKey(key)) {
      await retryRateLimited(async () => kv.delete(key));
    }
  },
  getAndDelete: async (key: string) => {
    if (!isStorableKey(key)) {
      return null;
    }
    const value = await kv.get(key);
    await kv.delete(key);
    return value;
  },
  /**
   * The type requires it, but only Better Auth's own rate-limit counter calls
   * it, and auth/rate-limit.ts replaces that. It refuses rather than count on
   * KV, whose per-key write limit would turn requests into errors.
   */
  // eslint-disable-next-line typescript/require-await -- a rejected promise, as the type wants, not a synchronous throw
  increment: async (): Promise<number> => {
    // eslint-disable-next-line functional/no-throw-statements, functional/no-promise-reject -- the counter Better Auth would build on this must not run
    throw new Error("Rate limits are counted by rate-limit bindings, not KV");
  },
});

/**
 * The same storage with `set` doing nothing, for a flow that must leave no
 * session behind. `get`, `getAndDelete` and `delete` stay real, so a single-use
 * challenge is still consumed.
 */
export const createReadOnlyKvSecondaryStorage = (kv: KVNamespace) => ({
  ...createKvSecondaryStorage(kv),
  set: async () => {
    // Deliberately writes nothing.
  },
});
