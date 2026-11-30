/**
 * Public mobile store feed — unauthenticated like the desktop feeds, so an
 * installed app can tell its user a newer binary is in TestFlight / Google
 * Play. It exposes only what a project explicitly released: a store build
 * with at least one submission, never its other builds.
 *
 *   GET /feeds/:projectId/(ios|android)/store.json[?profile=production]
 */
import { Effect } from "effect";

import { SubmissionsRepo } from "../repositories/submissions";
import { badRequest, notFound, runFeedEffect } from "./desktop-feeds";

import type { Platform } from "../models";

const STORE_ROUTE = /^\/feeds\/(?<projectId>[^/]+)\/(?<platform>ios|android)\/store\.json$/u;
const PROFILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

const serveStoreBuild = (projectId: string, platform: Platform, url: URL) =>
  Effect.gen(function* () {
    const profile = url.searchParams.get("profile") ?? "production";
    if (!PROFILE.test(profile)) {
      return badRequest("Invalid profile");
    }
    const build = yield* (yield* SubmissionsRepo).findLatestSubmittedStoreBuild({
      projectId,
      platform,
      profile,
    });
    if (build === null) {
      return notFound();
    }
    const body = {
      version: build.appVersion,
      buildNumber: build.buildNumber,
      runtimeVersion: build.runtimeVersion,
    };
    return Response.json(body, {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "public, max-age=60",
        "access-control-allow-origin": "*",
      },
    });
  });

/** Route a store feed request, or `null` when the path is not one. */
export const matchStoreFeedRoute = async (
  request: Request,
  env: Env,
  url: URL,
): Promise<Response | null> => {
  const match = STORE_ROUTE.exec(url.pathname)?.groups;
  const projectId = match?.["projectId"];
  const platform = match?.["platform"];
  if (projectId === undefined || (platform !== "ios" && platform !== "android")) {
    return null;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return Response.json(
      { code: "METHOD_NOT_ALLOWED", message: "Feeds are read-only" },
      { status: 405 },
    );
  }
  return runFeedEffect(serveStoreBuild(projectId, platform, url), env);
};
