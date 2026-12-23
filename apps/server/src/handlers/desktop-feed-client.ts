/** Who asks a desktop update feed, and what a check of one records. */
import { Effect } from "effect";

import { DesktopAnalytics } from "../domain/desktop-analytics";
import { desktopClientVersion } from "../domain/desktop-client-version";

import type { DesktopFeedEntry } from "../desktop-release-models";
import type { DesktopCheckEvent } from "../domain/desktop-analytics";

/** The install id a client bucketed itself with, from the query or a header. */
const installIdOf = (request: Request, url: URL): string | null =>
  url.searchParams.get("installId") ?? request.headers.get("x-install-id");

/** Who is asking a feed: what rollout bucketing and telemetry need from the request. */
export interface FeedClient {
  readonly installId: string | null;
  readonly clientVersion: string | undefined;
  /** Only a GET is a check; a HEAD is a probe. */
  readonly counted: boolean;
}

export const feedClientOf = (request: Request, url: URL): FeedClient => ({
  installId: installIdOf(request, url),
  clientVersion: desktopClientVersion({
    userAgent: request.headers.get("user-agent"),
    query: url.searchParams,
  }),
  counted: request.method === "GET",
});

export const servedOf = (entry: DesktopFeedEntry | undefined) =>
  entry === undefined ? undefined : { releaseId: entry.id, version: entry.appVersion };

/** One feed check, best-effort (see `DesktopAnalytics`). */
export const recordCheck = (
  client: FeedClient,
  event: Omit<DesktopCheckEvent, "installId" | "clientVersion">,
) =>
  client.counted
    ? Effect.gen(function* () {
        yield* (yield* DesktopAnalytics).recordCheck({
          ...event,
          installId: client.installId,
          clientVersion: client.clientVersion,
        });
      })
    : Effect.void;
