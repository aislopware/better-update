import { Context, Effect, Layer } from "effect";
import { groupBy } from "es-toolkit";

import type { Kysely } from "kysely";

import { kyselyDb } from "../cloudflare/db";
import { extractReachableBranchIds } from "../domain/branch-mapping";
import { toDbNull } from "../lib/nullable";
import { OTA_PLATFORMS } from "../models";

import type { DB } from "../db/schema";
import type {
  BuildCompatibilityChannelModel,
  BuildCompatibilityMatrixModel,
  MissingRuntimeVersionBuildModel,
  Platform,
} from "../models";

// -- Port ------------------------------------------------------------------

export interface CompatibilityRepository {
  readonly getBuildMatrix: (params: {
    readonly projectId: string;
  }) => Effect.Effect<BuildCompatibilityMatrixModel>;
}

export class CompatibilityRepo extends Context.Service<
  CompatibilityRepo,
  CompatibilityRepository
>()("api/CompatibilityRepo") {}

// -- D1 Adapter ------------------------------------------------------------

interface ChannelRow {
  id: string;
  name: string;
  branch_id: string;
  branch_mapping_json: string | null;
  is_paused: number;
}

interface UpdateRow {
  id: string;
  branch_id: string;
  platform: Platform;
  runtime_version: string;
  message: string;
  created_at: string;
}

const platformRuntimeKey = (platform: Platform, runtimeVersion: string) =>
  `${platform}:${runtimeVersion}`;

interface BranchRuntimeSummary {
  readonly platform: Platform;
  readonly runtimeVersion: string;
  readonly updateCount: number;
  readonly latestUpdate: UpdateRow;
}

type ChannelRuntimeSummary = BranchRuntimeSummary;

type ChannelDefinition = ChannelRow & {
  readonly branchIds: readonly string[];
};

const groupRuntimeKey = (branchId: string, platform: Platform, runtimeVersion: string) =>
  `${branchId}:${platformRuntimeKey(platform, runtimeVersion)}`;

const compareRuntimeSummary = (left: BranchRuntimeSummary, right: BranchRuntimeSummary) =>
  left.platform.localeCompare(right.platform) ||
  left.runtimeVersion.localeCompare(right.runtimeVersion);

const isNewerUpdate = (candidate: UpdateRow, current: UpdateRow) =>
  candidate.created_at > current.created_at ||
  (candidate.created_at === current.created_at && candidate.id > current.id);

const resolveChannelBranchIds = (channel: ChannelRow) => {
  const mappingJson = channel.branch_mapping_json;
  // Always union the channel's default branch_id (its EAS-convention served
  // fallback) so a branch that is actually being served is never dropped from
  // the matrix — mirrors the reaper's backstop in
  // channels.listReachableBranchIdsByProject.
  return mappingJson === null
    ? Effect.succeed([channel.branch_id])
    : Effect.succeed([...new Set([channel.branch_id, ...extractReachableBranchIds(mappingJson)])]);
};

/**
 * The updates each (branch, platform, runtime version) can serve, newest first:
 * published ones from the latest down to the first fully rolled-out update,
 * which shields everything older, without the reverted (0%) ones between. An
 * embedded baseline is a patch-base registration and no device is ever served
 * one, so it neither counts nor shields. The walk is `collectServableUpdates`,
 * cut off in SQL so the shielded history never leaves the database.
 */
const selectServableUpdates = (db: Kysely<DB>, projectId: string) =>
  db
    .selectFrom((from) =>
      from
        .selectFrom("updates")
        .select((eb) => [
          "id",
          "branch_id",
          "platform",
          "runtime_version",
          "message",
          "created_at",
          "rollout_percentage",
          // Fully rolled-out updates of the tuple from the newest to this row.
          eb.fn
            .countAll<number>()
            .filterWhere("rollout_percentage", "=", 100)
            .over((over) =>
              over
                .partitionBy(["branch_id", "platform", "runtime_version"])
                .orderBy("created_at", "desc")
                .orderBy("id", "desc"),
            )
            .as("full_seen"),
        ])
        .where("branch_id", "in", (eb) =>
          eb.selectFrom("branches").select("id").where("project_id", "=", projectId),
        )
        .where("is_embedded", "=", (eb) => eb.lit(0))
        .as("u"),
    )
    .select(["u.id", "u.branch_id", "u.platform", "u.runtime_version", "u.message", "u.created_at"])
    .where("u.rollout_percentage", ">", 0)
    .where((eb) =>
      eb.or([
        eb("u.full_seen", "=", 0),
        eb.and([eb("u.full_seen", "=", 1), eb("u.rollout_percentage", "=", 100)]),
      ]),
    )
    .orderBy("u.branch_id", "asc")
    .orderBy("u.platform", "asc")
    .orderBy("u.runtime_version", "asc")
    .orderBy("u.created_at", "desc")
    .orderBy("u.id", "desc");

export const CompatibilityRepoLive = Layer.succeed(CompatibilityRepo, {
  getBuildMatrix: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const [buildKeys, channelRows, updateRows] = yield* Effect.all(
        [
          Effect.promise(async () =>
            // OTA platforms only (a macOS build never takes updates); the
            // runtime_version IS NOT NULL filter makes it non-nullable at
            // runtime despite the nullable schema column.
            db
              .selectFrom("builds")
              .select(["platform", "runtime_version"])
              .distinct()
              .where("project_id", "=", params.projectId)
              .where("platform", "in", OTA_PLATFORMS)
              .where("runtime_version", "is not", null)
              .$narrowType<{ platform: Platform; runtime_version: string }>()
              .execute(),
          ),
          Effect.promise(async () =>
            db
              .selectFrom("channels")
              .select(["id", "name", "branch_id", "branch_mapping_json", "is_paused"])
              .where("project_id", "=", params.projectId)
              .orderBy("name", "asc")
              .execute(),
          ),
          Effect.promise(async () => selectServableUpdates(db, params.projectId).execute()),
        ],
        { concurrency: "unbounded" },
      );

      const channelDefinitions: readonly ChannelDefinition[] = yield* Effect.all(
        channelRows.map((channel) =>
          Effect.map(resolveChannelBranchIds(channel), (branchIds) => ({
            ...channel,
            branchIds,
          })),
        ),
      );

      const updatesByBranchRuntime = groupBy(updateRows, (update) =>
        groupRuntimeKey(update.branch_id, update.platform, update.runtime_version),
      );

      const branchSummariesByBranchId = Object.values(updatesByBranchRuntime).reduce(
        (branches, updates) => {
          // Newest first, so the head is what the branch serves right now.
          const [latestUpdate] = updates;
          if (!latestUpdate) {
            return branches;
          }

          const existing = branches.get(latestUpdate.branch_id);
          const summary: BranchRuntimeSummary = {
            platform: latestUpdate.platform,
            runtimeVersion: latestUpdate.runtime_version,
            updateCount: updates.length,
            latestUpdate,
          };

          if (existing) {
            existing.push(summary);
          } else {
            branches.set(latestUpdate.branch_id, [summary]);
          }

          return branches;
        },
        new Map<string, BranchRuntimeSummary[]>(),
      );

      const channelSummaries = channelDefinitions.reduce((channels, channel) => {
        const summaries = channel.branchIds
          .flatMap((branchId) => branchSummariesByBranchId.get(branchId) ?? [])
          .reduce((runtimeSummaries, summary) => {
            const key = platformRuntimeKey(summary.platform, summary.runtimeVersion);
            const existing = runtimeSummaries.get(key);

            runtimeSummaries.set(
              key,
              existing
                ? {
                    platform: summary.platform,
                    runtimeVersion: summary.runtimeVersion,
                    updateCount: existing.updateCount + summary.updateCount,
                    latestUpdate: isNewerUpdate(summary.latestUpdate, existing.latestUpdate)
                      ? summary.latestUpdate
                      : existing.latestUpdate,
                  }
                : summary,
            );

            return runtimeSummaries;
          }, new Map<string, ChannelRuntimeSummary>());

        channels.set(channel.id, summaries);
        return channels;
      }, new Map<string, Map<string, ChannelRuntimeSummary>>());

      const uploadedBuildKeys = buildKeys.reduce((keys, row) => {
        keys.add(platformRuntimeKey(row.platform, row.runtime_version));
        return keys;
      }, new Set<string>());

      const channelStatusByKey: Record<string, BuildCompatibilityChannelModel[]> = {};
      uploadedBuildKeys.forEach((key) => {
        channelStatusByKey[key] = channelDefinitions.map((channel) => {
          const summary = channelSummaries.get(channel.id)?.get(key);
          return {
            channelId: channel.id,
            updateCount: summary?.updateCount ?? 0,
            latestUpdateId: toDbNull(summary?.latestUpdate.id),
            latestUpdateMessage: toDbNull(summary?.latestUpdate.message),
            latestUpdateCreatedAt: toDbNull(summary?.latestUpdate.created_at),
          } satisfies BuildCompatibilityChannelModel;
        });
      });

      return {
        channels: channelDefinitions.map((channel) => ({
          channelId: channel.id,
          channelName: channel.name,
          isPaused: channel.is_paused === 1,
          rolloutActive: channel.branch_mapping_json !== null,
        })),
        channelStatusByKey,
        missingRuntimeVersions: channelDefinitions.flatMap((channel) =>
          channel.is_paused === 1
            ? []
            : [...(channelSummaries.get(channel.id)?.values() ?? [])]
                .toSorted(compareRuntimeSummary)
                .filter(
                  (summary) =>
                    !uploadedBuildKeys.has(
                      platformRuntimeKey(summary.platform, summary.runtimeVersion),
                    ),
                )
                .map(
                  (summary) =>
                    ({
                      channelId: channel.id,
                      channelName: channel.name,
                      platform: summary.platform,
                      runtimeVersion: summary.runtimeVersion,
                      updateCount: summary.updateCount,
                      latestUpdateId: summary.latestUpdate.id,
                      latestUpdateMessage: summary.latestUpdate.message,
                      latestUpdateCreatedAt: summary.latestUpdate.created_at,
                      rolloutActive: channel.branch_mapping_json !== null,
                    }) satisfies MissingRuntimeVersionBuildModel,
                ),
        ),
      };
    }),
});
