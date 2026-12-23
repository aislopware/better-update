import {
  adoptionQueryOptions,
  desktopAnalyticsQueryOptions,
  platformAnalyticsQueryOptions,
} from "@better-update/api-client/react";
import { useSuspenseQueries } from "@tanstack/react-query";

import type { AnalyticsPeriod } from "./-analytics-charts";

/** One kind of traffic: rows to plot, none in the period, or no answer. */
type HalfStatus = "data" | "empty" | "unavailable";

/**
 * What the section can draw, decided once for every card.
 *
 * `unavailable` is the read path being down; `empty` is the far more common
 * case of a project no device has checked into yet. `ready` means at least one
 * of the two kinds of traffic has data: OTA devices (the update cards) and
 * desktop apps polling the update feeds (the desktop card) — a desktop-only
 * project has no use for the OTA cards. The two live in separate datasets and
 * fail apart, so each half keeps its own state. Reads the same cache keys as
 * the charts below, so asking a beat early costs no extra request.
 *
 * A desktop half with no answer does not make the section `unavailable`: a
 * dataset exists only after its first write, so on an instance that serves no
 * desktop feed that query may never be answered.
 */
export type AnalyticsStatus =
  | { readonly kind: "unavailable" }
  | { readonly kind: "empty"; readonly desktopUnavailable: boolean }
  | { readonly kind: "ready"; readonly ota: HalfStatus; readonly desktop: HalfStatus };

const halfStatus = (hasData: boolean, unavailable: boolean): HalfStatus => {
  if (hasData) {
    return "data";
  }
  return unavailable ? "unavailable" : "empty";
};

export const useAnalyticsStatus = (
  orgId: string,
  projectId: string,
  period: AnalyticsPeriod,
): AnalyticsStatus =>
  useSuspenseQueries({
    queries: [
      adoptionQueryOptions(orgId, projectId, period),
      platformAnalyticsQueryOptions(orgId, projectId, period),
      desktopAnalyticsQueryOptions(orgId, projectId, period),
    ],
    combine: ([adoption, platform, desktop]): AnalyticsStatus => {
      const ota = halfStatus(
        adoption.data.updates.length > 0 || platform.data.platforms.length > 0,
        adoption.data.unavailable || platform.data.unavailable,
      );
      const desktopFeeds = halfStatus(
        desktop.data.checks > 0 || desktop.data.releases.length > 0,
        desktop.data.unavailable,
      );
      if (ota === "data" || desktopFeeds === "data") {
        return { kind: "ready", ota, desktop: desktopFeeds };
      }
      return ota === "unavailable"
        ? { kind: "unavailable" }
        : { kind: "empty", desktopUnavailable: desktopFeeds === "unavailable" };
    },
  });
