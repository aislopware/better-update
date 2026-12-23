import { isCanonicalTimestamp } from "@better-update/expo-protocol";
import { Clock, Effect } from "effect";

import { nextServedMs, servedCommitTime, servedCreatedAt } from "../domain/signed-update-recency";
import { Conflict } from "../errors";
import { UpdateRepo } from "../repositories";

import type { Platform } from "../models";

const HOUR_MS = 60 * 60 * 1000;

// How far ahead of the server clock a publishing machine may stamp a signed
// update or a rollback. Wide, so a badly set clock does not stop a rollback in
// an incident, but a wrong year must not block a runtime version until then.
const MAX_AHEAD_HOURS = 24;

// D1 orders `created_at` as text, which is time order only for canonical dates.
const hiddenByInvalidDate = (createdAt: string, liveCreatedAt: string): boolean =>
  createdAt <= liveCreatedAt && !isCanonicalTimestamp(liveCreatedAt);

/**
 * The time (ms) to stamp a new row with so that it really becomes the one
 * devices receive (see domain/signed-update-recency), or a Conflict.
 *
 * - An unsigned update is stamped by the server, just after the live row when
 *   that row is ahead of the server clock.
 * - A PRECOMPUTED row (signed manifest, rollback directive) is served verbatim
 *   and stored under its own commitTime, so the returned time does not apply to
 *   it. One that is not strictly newer than the live row would never be applied
 *   on a device, and one far in the future would block everything after it.
 * - A live row with a non-canonical date (accepted by older servers) can sort
 *   above every row that follows it, so a publish that would lose is refused.
 * - An embedded baseline is never served, so nothing constrains it.
 *
 * Callers run it under the publish Durable Object's single-writer lock, so the
 * read-then-act has no concurrent writer to race.
 */
export const resolvePublishTime = (params: {
  readonly manifestBody: string | null;
  readonly directiveBody: string | null;
  readonly isEmbedded: boolean;
  readonly branchId: string;
  readonly platform: Platform;
  readonly runtimeVersion: string;
}): Effect.Effect<number, Conflict, UpdateRepo> =>
  Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    if (params.isEmbedded) {
      return nowMs;
    }
    const updateRepo = yield* UpdateRepo;
    const latest = yield* updateRepo.findLatestServedRow({
      branchId: params.branchId,
      platform: params.platform,
      runtimeVersion: params.runtimeVersion,
    });
    const commitTime = servedCommitTime(params);
    const publishMs = commitTime === null ? nextServedMs({ nowMs, latest }) : nowMs;
    if (
      latest !== null &&
      hiddenByInvalidDate(commitTime ?? new Date(publishMs).toISOString(), latest.createdAt)
    ) {
      return yield* new Conflict({
        message: `The live update of this branch, platform and runtime version has an invalid date (${latest.createdAt}), so devices would not receive this one. Delete that update, then publish again.`,
      });
    }
    if (commitTime === null) {
      return publishMs;
    }
    if (Date.parse(commitTime) > nowMs + MAX_AHEAD_HOURS * HOUR_MS) {
      return yield* new Conflict({
        message: `Clock skew: this update's commitTime (${commitTime}) is more than ${String(MAX_AHEAD_HOURS)} hours ahead of the server clock (${new Date(nowMs).toISOString()}). Devices would refuse every later signed update until then — correct the publishing machine's clock, or the --commit-time value, and publish again.`,
      });
    }
    if (latest !== null && commitTime <= servedCreatedAt(latest)) {
      return yield* new Conflict({
        message: `Clock skew: this update's commitTime (${commitTime}) is not newer than the latest published update (${servedCreatedAt(latest)}) for this branch/platform/runtimeVersion. The device selects updates by commitTime, so this update would never be applied — sync the publishing machine's clock and republish. If that clock is right, the live update came from a machine with a fast clock: publish again with a later commitTime.`,
      });
    }
    return publishMs;
  });
