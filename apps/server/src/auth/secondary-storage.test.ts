import { createKvSecondaryStorage, createReadOnlyKvSecondaryStorage } from "./secondary-storage";

interface StoredEntry {
  readonly value: string;
  readonly expirationTtl: number | undefined;
}

const createFakeKv = () => {
  const entries = new Map<string, StoredEntry>();
  return {
    entries,
    namespace: {
      get: async (key: string) => entries.get(key)?.value ?? null,
      put: async (key: string, value: string, options?: { expirationTtl?: number }) => {
        entries.set(key, { value, expirationTtl: options?.expirationTtl });
      },
      delete: async (key: string) => {
        entries.delete(key);
      },
    } as unknown as KVNamespace,
  };
};

describe(createKvSecondaryStorage, () => {
  it("reads a value back and drops it in one call", async () => {
    const kv = createFakeKv();
    const storage = createKvSecondaryStorage(kv.namespace);
    await storage.set("session", "token");

    await expect(storage.getAndDelete("session")).resolves.toBe("token");
    await expect(storage.get("session")).resolves.toBeNull();
  });

  it("returns null from getAndDelete for a key that is not there", async () => {
    const kv = createFakeKv();
    await expect(
      createKvSecondaryStorage(kv.namespace).getAndDelete("missing"),
    ).resolves.toBeNull();
  });

  // 512 bytes is the limit, and an accented letter takes two.
  it.each([
    ["of too many letters", "k".repeat(513)],
    ["of too many accented letters", "\u00E9".repeat(257)],
    ["with half a surrogate pair", "one-time-token:\uD800"],
  ])("takes a key %s as one that is not there, except to write", async (_name, key) => {
    const refuse = async () => {
      throw new Error("KV refuses this key");
    };
    const storage = createKvSecondaryStorage({
      get: refuse,
      put: refuse,
      delete: refuse,
    } as unknown as KVNamespace);
    await expect(storage.get(key)).resolves.toBeNull();
    await expect(storage.getAndDelete(key)).resolves.toBeNull();
    await expect(storage.delete(key)).resolves.toBeUndefined();
    await expect(storage.set(key, "value")).rejects.toThrow("KV refuses");
    await expect(storage.get("k".repeat(512))).rejects.toThrow("KV refuses");
  });

  // KV rejects a shorter expiration, and Better Auth passes the remaining
  // lifetime of a session, down to 0. A key without one would never expire.
  it("floors a short TTL at KV's 60s minimum", async () => {
    const kv = createFakeKv();
    const storage = createKvSecondaryStorage(kv.namespace);

    await storage.set("ending", "value", 0);
    await storage.set("short", "value", 5);
    await storage.set("long", "value", 300);
    await storage.set("forever", "value");

    expect(kv.entries.get("ending")).toStrictEqual({ value: "value", expirationTtl: 60 });
    expect(kv.entries.get("short")).toStrictEqual({ value: "value", expirationTtl: 60 });
    expect(kv.entries.get("long")).toStrictEqual({ value: "value", expirationTtl: 300 });
    expect(kv.entries.get("forever")).toStrictEqual({ value: "value", expirationTtl: undefined });
  });

  describe("a rejected write", () => {
    const failingPut = (message: string, failures: number) => {
      const kv = createFakeKv();
      const put = vi.fn<(key: string, value: string) => Promise<void>>(async (...args) =>
        kv.namespace.put(...args),
      );
      for (let count = 0; count < failures; count += 1) {
        put.mockRejectedValueOnce(new Error(message));
      }
      return { ...kv, put, namespace: { ...kv.namespace, put } as unknown as KVNamespace };
    };

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("is retried when KV reports two writes to one key within a second", async () => {
      const kv = failingPut("KV PUT failed: 429 Too Many Requests", 2);
      const written = createKvSecondaryStorage(kv.namespace).set("session", "token", 300);

      await vi.advanceTimersByTimeAsync(999);
      expect(kv.put).toHaveBeenCalledTimes(1);

      await vi.runAllTimersAsync();
      await written;
      expect(kv.put).toHaveBeenCalledTimes(3);
      expect(kv.entries.get("session")).toStrictEqual({ value: "token", expirationTtl: 300 });
    });

    it("reaches the caller when the retries fail too", async () => {
      const kv = failingPut("KV PUT failed: 429 Too Many Requests", 3);
      const written = createKvSecondaryStorage(kv.namespace).set("session", "token");

      await Promise.all([expect(written).rejects.toThrow("429"), vi.runAllTimersAsync()]);
      expect(kv.put).toHaveBeenCalledTimes(3);
    });

    it("is retried for a delete, which ends a session", async () => {
      const kv = createFakeKv();
      const remove = vi
        .fn<(key: string) => Promise<void>>(async (key) => kv.namespace.delete(key))
        .mockRejectedValueOnce(new Error("KV DELETE failed: 429 Too Many Requests"));
      const storage = createKvSecondaryStorage({ ...kv.namespace, delete: remove });
      await storage.set("session", "token");

      await Promise.all([storage.delete("session"), vi.runAllTimersAsync()]);

      expect(kv.entries.size).toBe(0);
    });

    it("is not retried for any other error", async () => {
      const kv = failingPut("KV PUT failed: 400 Invalid key", 1);

      await expect(createKvSecondaryStorage(kv.namespace).set("session", "token")).rejects.toThrow(
        "400",
      );
      expect(kv.put).toHaveBeenCalledTimes(1);
    });
  });
});

describe(createReadOnlyKvSecondaryStorage, () => {
  it("writes nothing on set but still consumes a key", async () => {
    const kv = createFakeKv();
    await createKvSecondaryStorage(kv.namespace).set("challenge", "value");
    const storage = createReadOnlyKvSecondaryStorage(kv.namespace);

    await storage.set();
    expect([...kv.entries.keys()]).toStrictEqual(["challenge"]);

    await expect(storage.getAndDelete("challenge")).resolves.toBe("value");
    expect(kv.entries.size).toBe(0);
  });
});
