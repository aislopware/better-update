import { Context, Effect, Option } from "effect";

export class CloudflareEnvTag extends Context.Service<CloudflareEnvTag, Env>()(
  "server/CloudflareEnv",
) {}
/**
 * The per-request D1 session. Created once at the request boundary via
 * `env.DB.withSession(...)` so every query in the request shares one bookmark,
 * giving sequential consistency / read-your-writes across read replicas. Safe
 * when replication is disabled: D1 then routes the session to the primary.
 */
export class D1SessionTag extends Context.Service<D1SessionTag, D1DatabaseSession>()(
  "server/D1Session",
) {}
class CloudflareExecutionContextTag extends Context.Service<
  CloudflareExecutionContextTag,
  ExecutionContext
>()("server/CloudflareExecutionContext") {}
class CloudflareRequestTag extends Context.Service<CloudflareRequestTag, Request>()(
  "server/CloudflareRequest",
) {}

const fromFiberContext = <Identifier, Service>(
  tag: Context.Key<Identifier, Service>,
  label: string,
): Effect.Effect<Service> =>
  Effect.withFiber((fiber) =>
    Option.match(Context.getOption(fiber.context, tag), {
      onNone: () => Effect.die(new Error(`${label} is not set`)),
      onSome: Effect.succeed,
    }),
  );

export const cloudflareEnv: Effect.Effect<Env> = fromFiberContext(
  CloudflareEnvTag,
  "Cloudflare env",
);

export const cloudflareCtx: Effect.Effect<ExecutionContext> = fromFiberContext(
  CloudflareExecutionContextTag,
  "Cloudflare execution context",
);

export const cloudflareRequest: Effect.Effect<Request> = fromFiberContext(
  CloudflareRequestTag,
  "Cloudflare request",
);

export const d1Session: Effect.Effect<D1DatabaseSession> = fromFiberContext(
  D1SessionTag,
  "D1 session",
);

/**
 * Open a D1 session anchored at the given constraint or bookmark. `undefined`
 * defaults to `"first-primary"`: the first query sees every committed write,
 * later ones may use a replica and stay consistent with it.
 *
 * Primary is the default because with read replication on, a session that
 * starts on a replica may be "arbitrarily out of date" (D1 docs). A request
 * that reads what an EARLIER request wrote (the CLI's multi-request publish,
 * the publish coordinator's read-then-insert guards, GC sweeps) must not start
 * there. Only routes that tolerate replica lag opt into
 * {@link makeReplicaD1Session}.
 */
export const makeD1Session = (
  env: Env,
  // A bookmark (opaque string) to resume a client's prior consistency, or a
  // `"first-primary"` / `"first-unconstrained"` constraint. Both are strings to
  // D1, so the parameter is typed as the bookmark alias.
  constraintOrBookmark?: D1SessionBookmark,
): D1DatabaseSession => env.DB.withSession(constraintOrBookmark ?? "first-primary");

/**
 * A session whose first query may run on the nearest read replica. For the
 * public, read-only device routes (manifest, bundle) where a few seconds of
 * replica lag after a publish only delays an update, and every query saved a
 * round trip to the primary's region is device-launch latency.
 */
export const makeReplicaD1Session = (env: Env): D1DatabaseSession =>
  env.DB.withSession("first-unconstrained");

export const makeCloudflareRequestContext = (
  env: Env,
  ctx: ExecutionContext,
  request: Request,
  session: D1DatabaseSession,
) =>
  Context.make(CloudflareEnvTag, env).pipe(
    Context.add(CloudflareExecutionContextTag, ctx),
    Context.add(CloudflareRequestTag, request),
    Context.add(D1SessionTag, session),
  );

export const provideCloudflareEnv = <Success, Failure, Requirements>(
  effect: Effect.Effect<Success, Failure, Requirements>,
  env: Env,
  session: D1DatabaseSession = makeD1Session(env),
) =>
  effect.pipe(
    Effect.provideService(CloudflareEnvTag, env),
    Effect.provideService(D1SessionTag, session),
  );

export const provideCloudflareRequestContext = <Success, Failure, Requirements>(
  effect: Effect.Effect<Success, Failure, Requirements>,
  env: Env,
  ctx: ExecutionContext,
  request: Request,
  session: D1DatabaseSession = makeD1Session(env),
) =>
  effect.pipe(
    Effect.provideService(CloudflareEnvTag, env),
    Effect.provideService(CloudflareExecutionContextTag, ctx),
    Effect.provideService(CloudflareRequestTag, request),
    Effect.provideService(D1SessionTag, session),
  );
