import { serializeManifestFilters } from "../protocol/sfv";

import type { UpdateRow } from "../repositories/manifest";
import type { ResponseType } from "./manifest-cache";

export type ManifestFilters = Record<string, string>;

export type TrackManifestResponse = (
  branchId: string,
  updateId: string,
  responseType: ResponseType,
) => void;

export const responseTypeFor = (update: Pick<UpdateRow, "is_rollback">): ResponseType =>
  update.is_rollback === 1 ? "directive" : "manifest";

// EMIT expo-manifest-filters as a stateless response-time decoration. The
// filters are the already-parsed per-(project,
// scopeKey) scalar map from the P0c store (read ONCE in serveRequest, threaded
// down, not re-read here). When undefined/empty we set NO header — the safe
// default: the client treats absent filters as `nil` => every update passes
// (identical to today). Applied at the single exit so a cache HIT also re-emits
// the CURRENT filters (the cached body never carries this header).
export const emitManifestFilters = (
  response: Response,
  filters: ManifestFilters | undefined,
): Response => {
  if (filters === undefined) {
    return response;
  }
  const serialized = serializeManifestFilters(filters);
  if (serialized.length === 0) {
    return response;
  }
  response.headers.set("expo-manifest-filters", serialized);
  return response;
};
