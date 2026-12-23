import { env } from "cloudflare:workers";

// Puts another request, or a failure, at one exact binding call of the worker.
// The races and lost replies these tests are about need a gap of a few
// milliseconds, so the binding prototypes are patched instead of hoping for one.
// Durable Objects run in the same isolate and are covered too.

/** A binding call as text: the SQL of a statement or batch, or `r2 delete ["key"]`. */
type CallMatcher = (call: string) => boolean;
type Verdict = "run" | "fail" | "lose-reply";
type Interceptor = (call: string) => Promise<Verdict>;
type Method = (...args: readonly unknown[]) => Promise<unknown>;

const state: { interceptor: Interceptor | null } = { interceptor: null };

const patch = (
  target: object,
  method: string,
  describeCall: (self: unknown, args: readonly unknown[]) => string,
) => {
  const prototype: unknown = Object.getPrototypeOf(target);
  const original = Reflect.get(prototype as object, method) as Method;
  Reflect.set(
    prototype as object,
    method,
    async function intercepted(this: unknown, ...args: readonly unknown[]) {
      const { interceptor } = state;
      const call = interceptor === null ? "" : describeCall(this, args);
      const verdict = interceptor === null ? "run" : await interceptor(call);
      if (verdict === "fail") {
        throw new Error(`Injected failure of ${call}`);
      }
      const result = await Reflect.apply(original, this, args);
      if (verdict === "lose-reply") {
        throw new Error(`Injected loss of the reply to ${call}`);
      }
      return result;
    },
  );
};

const sqlOf = (statement: unknown) => (statement as { readonly statement: string }).statement;

patch(env.DB.prepare("SELECT 1"), "all", sqlOf);
patch(env.DB.withSession("first-primary"), "batch", (_self, [statements]) =>
  (statements as readonly unknown[]).map(sqlOf).join("; "),
);
patch(env.BUILD_BUCKET, "delete", (_self, [keys]) => `r2 delete ${JSON.stringify(keys)}`);
patch(env.BUILD_RESERVATIONS, "delete", (_self, [key]) => `kv delete ${String(key)}`);

const intercepting = async <Result>(interceptor: Interceptor, run: () => Promise<Result>) => {
  state.interceptor = interceptor;
  try {
    return await run();
  } finally {
    state.interceptor = null;
  }
};

/** Matches a call that contains `text`. */
export const callWith =
  (text: string): CallMatcher =>
  (call) =>
    call.includes(text);

/** Run `other` to its end right before the first call of `operation` that matches. */
export const interleave = async <Result, Other>(
  before: CallMatcher,
  operation: () => Promise<Result>,
  other: () => Promise<Other>,
): Promise<readonly [Result, Other]> => {
  const reached: { result?: Other } = {};
  const result = await intercepting(async (call) => {
    if (before(call)) {
      state.interceptor = null;
      reached.result = await other();
    }
    return "run";
  }, operation);
  if (!("result" in reached)) {
    throw new Error("The operation never made the call to interleave with");
  }
  return [result, reached.result];
};

/** Fail every matching call of `operation`, its retries included, before it runs. */
export const withFailing = async <Result>(
  matches: CallMatcher,
  operation: () => Promise<Result>,
): Promise<Result> => intercepting(async (call) => (matches(call) ? "fail" : "run"), operation);

/** Let the first matching call of `operation` take effect, then lose its reply. */
export const withLostReply = async <Result>(
  matches: CallMatcher,
  operation: () => Promise<Result>,
): Promise<Result> =>
  intercepting(async (call) => {
    if (!matches(call)) {
      return "run";
    }
    state.interceptor = null;
    return "lose-reply";
  }, operation);
