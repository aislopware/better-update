import { isOtaInstallableDistribution } from "@better-update/api";
import { Effect } from "effect";

import { AuthContext } from "../auth/context";
import { resolveActor } from "../auth/middleware";
import { assertAccess } from "../auth/policy";
import { BuildRuntime } from "../cloudflare/build-runtime";
import { provideCloudflareEnv } from "../cloudflare/context";
import { verifyInstallToken } from "../domain/install-token";
import { NotFound } from "../errors";
import { ServerInfrastructureLayer } from "../infrastructure-layer";
import { escapeXml } from "../lib/xml";
import { pascalToUpperSnake } from "../middleware/error-format";
import { BuildRepo, InstallArtifactRepo } from "../repositories";

import type { ServerInfrastructure } from "../infrastructure-layer";

const runBuildRouteEffect = async <Success, Failure>(
  effect: Effect.Effect<Success, Failure, ServerInfrastructure>,
  env: Env,
) =>
  Effect.runPromise(
    effect.pipe(Effect.provide(ServerInfrastructureLayer), (program) =>
      provideCloudflareEnv(program, env),
    ),
  );

interface ArtifactAccessInfo {
  readonly projectId: string;
  readonly r2Key: string;
}

/**
 * Which builds-bucket object a download route serves. The primary artifact
 * and the universal APK attached to an `aab` build share one authorization
 * story (signed install token, or a caller holding `build:read` on the
 * project); only the lookups differ.
 */
interface ArtifactSource {
  readonly notFoundMessage: string;
  readonly findR2KeyById: (
    buildId: string,
  ) => Effect.Effect<string | null, never, ServerInfrastructure>;
  readonly findAccessInfoByIdAndOrg: (
    buildId: string,
    organizationId: string,
  ) => Effect.Effect<ArtifactAccessInfo | null, never, ServerInfrastructure>;
}

const primaryArtifactSource: ArtifactSource = {
  notFoundMessage: "Build artifact not found",
  findR2KeyById: (buildId) =>
    Effect.gen(function* () {
      const repo = yield* BuildRepo;
      return yield* repo.findArtifactR2KeyById({ id: buildId });
    }),
  findAccessInfoByIdAndOrg: (buildId, organizationId) =>
    Effect.gen(function* () {
      const repo = yield* BuildRepo;
      return yield* repo.findArtifactAccessInfoByIdAndOrg({ id: buildId, organizationId });
    }),
};

const installApkSource: ArtifactSource = {
  notFoundMessage: "Build has no universal APK install artifact",
  findR2KeyById: (buildId) =>
    Effect.gen(function* () {
      const repo = yield* InstallArtifactRepo;
      return yield* repo.findR2KeyByBuildId({ buildId });
    }),
  findAccessInfoByIdAndOrg: (buildId, organizationId) =>
    Effect.gen(function* () {
      const repo = yield* InstallArtifactRepo;
      return yield* repo.findAccessInfoByBuildIdAndOrg({ buildId, organizationId });
    }),
};

// Artifact download without a signed token. The route runs outside the HttpApi
// middleware, so it resolves the caller and checks `build:read` itself, through
// the same two functions the management API uses.
const findArtifactForCaller = (request: Request, buildId: string, source: ArtifactSource) =>
  Effect.gen(function* () {
    // The answer is a redirect or an error, neither of which returns a cookie.
    const { actor } = yield* resolveActor(request.headers, { refresh: false });
    const access = yield* source.findAccessInfoByIdAndOrg(buildId, actor.organizationId);
    if (access === null) {
      return yield* new NotFound({ message: source.notFoundMessage });
    }
    yield* assertAccess("build", "read", {
      kind: "build",
      projectId: access.projectId,
      buildId,
    }).pipe(Effect.provideService(AuthContext, actor));
    return access.r2Key;
  });

const ERROR_STATUS = { Unauthorized: 401, Forbidden: 403, NotFound: 404 } as const;

const findInstallInfoById = (buildId: string) =>
  Effect.gen(function* () {
    const repo = yield* BuildRepo;
    return yield* repo.findInstallInfoById({ id: buildId });
  });

const getBuildObject = (key: string) =>
  Effect.gen(function* () {
    const runtime = yield* BuildRuntime;
    return yield* runtime.getObject({ key });
  });

const putBuildObject = (params: {
  readonly key: string;
  readonly body: ReadableStream | Uint8Array;
  readonly contentType: string;
}) =>
  Effect.gen(function* () {
    const runtime = yield* BuildRuntime;
    yield* runtime.putObject(params);
  });

const createBuildDownloadUrl = (key: string) =>
  Effect.gen(function* () {
    const runtime = yield* BuildRuntime;
    return yield* runtime.createDownloadUrl({ key, expiresIn: 900 });
  });

const resolveBuildDownloadUrl = async (_request: Request, env: Env, key: string) =>
  runBuildRouteEffect(createBuildDownloadUrl(key), env);

const verifySignedToken = async (
  buildId: string,
  token: string | null,
  expires: string | null,
  secret: string,
  env: Env,
): Promise<boolean> => {
  if (!token || !expires) {
    return false;
  }
  const expiresNum = Number.parseInt(expires, 10);
  if (!Number.isFinite(expiresNum)) {
    return false;
  }
  return runBuildRouteEffect(
    verifyInstallToken(buildId, token, expiresNum, secret).pipe(Effect.orElseSucceed(() => false)),
    env,
  );
};

const handleArtifactDownloadForCaller = async (
  request: Request,
  env: Env,
  buildId: string,
  source: ArtifactSource,
): Promise<Response> =>
  runBuildRouteEffect(
    findArtifactForCaller(request, buildId, source).pipe(
      Effect.flatMap(createBuildDownloadUrl),
      Effect.match({
        onSuccess: (url) => Response.redirect(url, 302),
        onFailure: ({ _tag, message }) =>
          Response.json(
            { code: pascalToUpperSnake(_tag), message },
            { status: ERROR_STATUS[_tag] },
          ),
      }),
    ),
    env,
  );

export const handleBuildArtifactDownload = async (
  request: Request,
  env: Env,
  buildId: string,
  source: ArtifactSource,
): Promise<Response> => {
  const url = new URL(request.url);
  const tokenValid = env.INSTALL_TOKEN_SECRET
    ? await verifySignedToken(
        buildId,
        url.searchParams.get("token"),
        url.searchParams.get("expires"),
        env.INSTALL_TOKEN_SECRET,
        env,
      )
    : false;

  if (!tokenValid) {
    return handleArtifactDownloadForCaller(request, env, buildId, source);
  }

  const r2Key = await runBuildRouteEffect(source.findR2KeyById(buildId), env);
  if (!r2Key) {
    return Response.json({ code: "NOT_FOUND", message: source.notFoundMessage }, { status: 404 });
  }

  const downloadUrl = await resolveBuildDownloadUrl(request, env, r2Key);
  return Response.redirect(downloadUrl, 302);
};

export const handleBuildInstallPlist = async (
  request: Request,
  env: Env,
  buildId: string,
): Promise<Response> => {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  const expires = url.searchParams.get("expires");

  if (!token || !expires || !env.INSTALL_TOKEN_SECRET) {
    return Response.json(
      { code: "UNAUTHORIZED", message: "Signed token required" },
      { status: 401 },
    );
  }

  const expiresNum = Number.parseInt(expires, 10);
  const valid =
    Number.isFinite(expiresNum) &&
    (await runBuildRouteEffect(
      verifyInstallToken(buildId, token, expiresNum, env.INSTALL_TOKEN_SECRET).pipe(
        Effect.orElseSucceed(() => false),
      ),
      env,
    ));
  if (!valid) {
    return Response.json(
      { code: "UNAUTHORIZED", message: "Invalid or expired token" },
      { status: 401 },
    );
  }

  const build = await runBuildRouteEffect(findInstallInfoById(buildId), env);

  if (!build) {
    return Response.json({ code: "NOT_FOUND", message: "Build not found" }, { status: 404 });
  }

  if (!isOtaInstallableDistribution(build.distribution)) {
    return Response.json(
      {
        code: "BAD_REQUEST",
        message:
          "Install plist only available for development, ad-hoc, or enterprise distributions",
      },
      { status: 400 },
    );
  }

  const artifactUrl = await resolveBuildDownloadUrl(request, env, build.r2Key);

  const bundleId = build.bundleId ?? "com.unknown.app";
  const appVersion = build.appVersion ?? "1.0.0";
  const title = build.message ?? "Build";

  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>items</key>
  <array>
    <dict>
      <key>assets</key>
      <array>
        <dict>
          <key>kind</key>
          <string>software-package</string>
          <key>url</key>
          <string>${escapeXml(artifactUrl)}</string>
        </dict>
      </array>
      <key>metadata</key>
      <dict>
        <key>bundle-identifier</key>
        <string>${escapeXml(bundleId)}</string>
        <key>bundle-version</key>
        <string>${escapeXml(appVersion)}</string>
        <key>kind</key>
        <string>software</string>
        <key>title</key>
        <string>${escapeXml(title)}</string>
      </dict>
    </dict>
  </array>
</dict>
</plist>`;

  return new Response(plist, {
    headers: { "content-type": "application/xml" },
  });
};

const handleTestBuildUpload = async (request: Request, env: Env): Promise<Response> => {
  if (env.TEST_MODE !== "true") {
    return Response.json({ code: "NOT_FOUND", message: "Not found" }, { status: 404 });
  }

  const key = new URL(request.url).searchParams.get("key");
  if (!key) {
    return Response.json(
      { code: "BAD_REQUEST", message: "Missing build object key" },
      { status: 400 },
    );
  }

  await runBuildRouteEffect(
    putBuildObject({
      key,
      body: request.body ?? new Uint8Array(),
      contentType: request.headers.get("content-type") ?? "application/octet-stream",
    }),
    env,
  );

  return new Response(null, { status: 200 });
};

const handleTestBuildDownload = async (request: Request, env: Env): Promise<Response> => {
  if (env.TEST_MODE !== "true") {
    return Response.json({ code: "NOT_FOUND", message: "Not found" }, { status: 404 });
  }

  const key = new URL(request.url).searchParams.get("key");
  if (!key) {
    return Response.json(
      { code: "BAD_REQUEST", message: "Missing build object key" },
      { status: 400 },
    );
  }

  const object = await runBuildRouteEffect(getBuildObject(key), env);
  if (!object) {
    return Response.json({ code: "NOT_FOUND", message: "Build object not found" }, { status: 404 });
  }

  const headers = new Headers();
  headers.set("content-type", object.contentType ?? "application/octet-stream");
  headers.set("content-length", object.size.toString());
  headers.set("cache-control", "no-store");
  return new Response(object.body, { headers });
};

export const matchBuildRoute = async (
  request: Request,
  env: Env,
  pathname: string,
): Promise<Response | null> => {
  if (pathname === "/__test/build-upload" && request.method === "PUT") {
    return handleTestBuildUpload(request, env);
  }

  if (pathname === "/__test/build-download" && request.method === "GET") {
    return handleTestBuildDownload(request, env);
  }

  const artifactMatch = /^\/api\/builds\/(?<buildId>[^/]+)\/artifact$/u.exec(pathname);
  if (artifactMatch?.[1] && request.method === "GET") {
    return handleBuildArtifactDownload(request, env, artifactMatch[1], primaryArtifactSource);
  }

  // The universal APK of an `aab` build: same token/session gate as the
  // primary artifact, different object.
  const installApkMatch = /^\/api\/builds\/(?<buildId>[^/]+)\/install-apk$/u.exec(pathname);
  if (installApkMatch?.[1] && request.method === "GET") {
    return handleBuildArtifactDownload(request, env, installApkMatch[1], installApkSource);
  }

  const installMatch = /^\/api\/builds\/(?<buildId>[^/]+)\/install$/u.exec(pathname);
  if (installMatch?.[1] && request.method === "GET") {
    return handleBuildInstallPlist(request, env, installMatch[1]);
  }

  return null;
};
