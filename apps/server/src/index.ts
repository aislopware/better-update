import { makeManagementWebHandler } from "./app-layer";
import { createAuth, isGithubEnabled, isGoogleEnabled } from "./auth";
import { rememberExecutionContext } from "./auth/organization-deletion";
import { makeCloudflareRequestContext, makeD1Session } from "./cloudflare/context";
import { applyD1Bookmark, readD1Bookmark } from "./cloudflare/db";
import {
  handleBundleRequest,
  handleScheduled,
  matchBuildRoute,
  matchDesktopFeedRoute,
  matchDeviceRegistrationRoute,
  matchStoreFeedRoute,
  serveManifest,
} from "./handlers";
import { structuredLog } from "./middleware/logging";

export {
  CreateBranchCoordinator,
  PublishCoordinator,
} from "./durable-objects/publish-coordinators";
const { handler } = makeManagementWebHandler();

const internalError = () =>
  Response.json(
    { code: "INTERNAL_SERVER_ERROR", message: "An unexpected error occurred" },
    { status: 500 },
  );

const handleHealth = async (env: Env): Promise<Response> => {
  const timestamp = new Date().toISOString();
  // Single SELECT 1 confirms D1 is reachable + responsive. Tolerate failure:
  // a degraded status is more useful than a 500 (clients can decide).
  // eslint-disable-next-line functional/no-try-statements -- catch all to map any binding/DB error into a degraded response without leaking internals
  try {
    await env.DB.prepare("SELECT 1").first();
    return Response.json({ status: "ok", timestamp });
  } catch (error) {
    structuredLog("warn", "Health probe failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return Response.json({ status: "degraded", timestamp }, { status: 503 });
  }
};

/** Handle Better Auth routes, giving empty error bodies a structured one */
const handleAuth = async (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> => {
  // eslint-disable-next-line functional/no-try-statements -- Better Auth may throw unhandled exceptions
  try {
    rememberExecutionContext(request, ctx);
    const response = await createAuth(env).handler(request);

    // Better-call returns null-body 500 for non-APIError exceptions (e.g. D1 errors);
    // Replace with a structured JSON body so the client always gets parseable output
    if (response.status >= 400 && !response.body) {
      return Response.json(
        { code: "INTERNAL_SERVER_ERROR", message: "An unexpected error occurred" },
        { status: response.status },
      );
    }

    return response;
  } catch (error) {
    structuredLog("error", "Auth handler error", {
      error: error instanceof Error ? error.message : String(error),
      ...(error instanceof Error && error.stack ? { stack: error.stack } : {}),
    });
    return internalError();
  }
};

const routeRequest = async (
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> => {
  const url = new URL(request.url);
  // One D1 session per request, anchored at the bookmark the client last saw,
  // else at the primary (makeD1Session): no client echoes the bookmark today,
  // and a CLI publish is several requests, each reading what the last wrote.
  const session = makeD1Session(env, readD1Bookmark(request));
  const requestContext = makeCloudflareRequestContext(env, ctx, request, session);

  // Better Auth handles its own auth routes
  if (url.pathname.startsWith("/api/auth")) {
    return handleAuth(request, env, ctx);
  }

  // Public server capabilities — unauthenticated; called before login to
  // Decide which auth providers to render.
  if (url.pathname === "/api/config" && request.method === "GET") {
    // `assetCdnUrl` lets the CLI render a signed manifest's non-launch asset
    // URLs against the origin the Worker actually serves regular assets from
    // (there is no `/assets/{hash}` route on the API origin), keeping signed
    // updates' image/font/extra-chunk assets loadable on-device.
    return Response.json(
      {
        githubEnabled: isGithubEnabled(env),
        googleEnabled: isGoogleEnabled(env),
        assetCdnUrl: env.ASSET_CDN_URL,
        // Remote killswitch: the CLI must be strictly newer than this to run. It
        // hard-blocks at startup when its version is <= this. "0.0.0" blocks nothing.
        //
        // The value is authored in `apps/server/cloudflare.config.ts`, so raising
        // it is a change to this package: give the commit a conventional type
        // that releases (`fix(server): …`) and the next `@better-update/server@`
        // tag deploys it. Verify the live value with `GET /api/config`, never by
        // reading the repo.
        requireCliVersionAbove: env.REQUIRE_CLI_VERSION_ABOVE,
        // What this server's republish does, for a newer CLI to ask before it
        // relies on it: an older server ignores both and publishes a copy that
        // no device can download, or one that is live for everyone.
        signedUpdateIds: true,
        republishRollout: true,
      },
      {
        // Same body for every caller (env vars only) and hit on every CLI
        // startup, so let Workers Cache answer it without invoking the Worker.
        // The TTL bounds killswitch propagation: a REQUIRE_CLI_VERSION_ABOVE
        // bump is visible within max-age, plus at most one stale serve during
        // the background stale-while-revalidate refresh.
        headers: { "cache-control": "public, max-age=60, stale-while-revalidate=300" },
      },
    );
  }

  // Public health probe — CLI/clients call this before long-running ops to
  // detect outages and warn the user fast. Light-weight; pings D1 to confirm
  // the database is reachable. Never throws — returns degraded status instead.
  if (url.pathname === "/api/health" && request.method === "GET") {
    return handleHealth(env);
  }

  // Expo Updates protocol — Worker-served launch bundle for bsdiff A-IM
  // content negotiation. Ordered before the manifest route (more specific
  // sub-path). projectId / updateId / hash; the hash is informational (the
  // launch asset is resolved by updateId), kept in the path so the URL is
  // content-addressed + cacheable.
  const bundleMatch =
    /^\/manifest\/(?<projectId>[^/]+)\/bundle\/(?<updateId>[^/]+)\/(?<hash>[^/]+)\/?$/u.exec(
      url.pathname,
    );
  if (bundleMatch?.[1] && bundleMatch[2] && request.method === "GET") {
    return handleBundleRequest(request, env, ctx, bundleMatch[1], bundleMatch[2]);
  }

  // Expo Updates protocol — unauthenticated manifest serving
  const manifestMatch = /^\/manifest\/(?<projectId>[^/]+)\/?$/u.exec(url.pathname);
  if (manifestMatch?.[1]) {
    return serveManifest(request, env, ctx, manifestMatch[1]);
  }

  // Build routes — artifact download + iOS install plist — and the public
  // update feeds (desktop updaters, mobile store build) serving released builds.
  const buildResponse =
    (await matchDesktopFeedRoute(request, env, url)) ??
    (await matchStoreFeedRoute(request, env, url)) ??
    (await matchBuildRoute(request, env, url.pathname));
  if (buildResponse) {
    return buildResponse;
  }

  // Device registration — Safari + mobileconfig flow (no auth)
  const registrationResponse = await matchDeviceRegistrationRoute(request, env, url.pathname);
  if (registrationResponse) {
    return registrationResponse;
  }

  // Effect HttpApi handles management routes + OpenAPI + Scalar docs. Thread the
  // session's latest bookmark back so the client can keep read-your-writes.
  return applyD1Bookmark(await handler(request, requestContext), session);
};

/**
 * Default-deny caching at the worker boundary: Workers Cache (the config's
 * `cache.enabled`) sits in FRONT of this fetch handler and stores any GET/HEAD
 * response whose Cache-Control opts in. Cacheability must therefore be an
 * explicit per-route decision — full bundles, `/api/config`, the feeds'
 * `releases.json`, `latest/download` and `store.json`, and the APT keys and
 * by-digest indexes opt in; everything that says nothing gets `no-store`
 * here so presigned redirects, install plists, auth and management responses
 * can never leak into a shared cache. Routes that already set a header
 * (manifest: `private, max-age=0`, update feeds: `private, max-age=60`,
 * patches: `no-store`, …) pass through untouched.
 */
const withDefaultCacheControl = (response: Response): Response => {
  if (response.headers.has("cache-control")) {
    return response;
  }
  // Redirect/error responses can carry immutable header guards; re-wrap instead
  // of mutating in place. Body is passed through by reference, not buffered.
  const wrapped = new Response(response.body, response);
  wrapped.headers.set("cache-control", "no-store");
  return wrapped;
};

const handleRequest = async (
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> => {
  // eslint-disable-next-line functional/no-try-statements -- imperative shell error boundary
  try {
    return withDefaultCacheControl(await routeRequest(request, env, ctx));
  } catch (error) {
    structuredLog("error", "Unhandled request error", {
      method: request.method,
      path: new URL(request.url).pathname,
      error: error instanceof Error ? error.message : String(error),
      ...(error instanceof Error && error.stack ? { stack: error.stack } : {}),
    });
    return withDefaultCacheControl(internalError());
  }
};

export default {
  async fetch(request, env, ctx) {
    if (request.method === "GET" || request.method === "HEAD") {
      return handleRequest(request, env, ctx);
    }
    // When a client disconnects, Workers cancels the request's work unless it is
    // in `waitUntil` (up to 30 s more), and Effect interrupts the handler once
    // `request.signal` aborts. A mutation must not stop between two writes, so it
    // gets both; an abandoned read may stop.
    const detached = new Request(request, { signal: null });
    const pending = handleRequest(detached, env, ctx);
    ctx.waitUntil(pending);
    return pending;
  },

  scheduled(event, env, ctx) {
    ctx.waitUntil(handleScheduled(env, event.cron));
  },
} satisfies ExportedHandler<Env>;
