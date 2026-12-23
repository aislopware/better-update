import { Context, Effect, Layer } from "effect";
import { sumBy } from "es-toolkit";

import type { NotNull } from "kysely";

import { kyselyDb } from "../cloudflare/db";
import { OTA_PLATFORMS } from "../models";

import type { Platform } from "../models";

// -- Port ------------------------------------------------------------------

export interface RuntimeAggregateModel {
  readonly version: string;
  readonly platforms: readonly Platform[];
  readonly buildsCount: number;
  readonly updatesCount: number;
  readonly latestActivity: string;
}

export interface RuntimeRepository {
  readonly findByProject: (params: {
    readonly projectId: string;
    readonly limit: number;
    readonly offset: number;
  }) => Effect.Effect<{ readonly items: readonly RuntimeAggregateModel[]; readonly total: number }>;
}

export class RuntimeRepo extends Context.Service<RuntimeRepo, RuntimeRepository>()(
  "api/RuntimeRepo",
) {}

// -- D1 Adapter ------------------------------------------------------------

// Fixed order so a row reads the same way every time, whichever platform the
// project happened to publish first.
const PLATFORM_ORDER: readonly Platform[] = ["ios", "android"];

const newerOf = (left: string, right: string): string => (left >= right ? left : right);

export const RuntimeRepoLive = Layer.succeed(RuntimeRepo, {
  // Two GROUP BY queries (builds and updates) merged per version. Runtime-version
  // cardinality is bounded by the project's release history, so the merged map is
  // small even when the underlying builds/updates tables are not.
  findByProject: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const [buildRows, updateRows] = yield* Effect.promise(async () =>
        Promise.all([
          db
            .selectFrom("builds")
            .select((eb) => [
              "runtime_version",
              "platform",
              eb.fn.countAll<number>().as("count"),
              eb.fn.max("created_at").as("latest"),
            ])
            .where("project_id", "=", params.projectId)
            // Non-Expo builds carry no runtime version and have no OTA runtime
            // row; macOS builds never take OTA updates at all.
            .where("platform", "in", OTA_PLATFORMS)
            .where("runtime_version", "is not", null)
            .groupBy(["runtime_version", "platform"])
            .$narrowType<{ platform: Platform; runtime_version: NotNull }>()
            .execute(),
          db
            .selectFrom("updates")
            .select((eb) => [
              "runtime_version",
              "platform",
              eb.fn.countAll<number>().as("count"),
              eb.fn.max("created_at").as("latest"),
            ])
            .where(
              "branch_id",
              "in",
              db.selectFrom("branches").select("id").where("project_id", "=", params.projectId),
            )
            // Published updates only, like the list each version links to: an
            // embedded baseline is a patch-base registration.
            .where("is_embedded", "=", (eb) => eb.lit(0))
            .groupBy(["runtime_version", "platform"])
            .execute(),
        ]),
      );

      const groups = [
        ...buildRows.map((row) => ({
          version: row.runtime_version,
          platform: row.platform,
          latest: row.latest,
          builds: row.count,
          updates: 0,
        })),
        ...updateRows.map((row) => ({
          version: row.runtime_version,
          platform: row.platform,
          latest: row.latest,
          builds: 0,
          updates: row.count,
        })),
      ];
      const items = Array.from(
        Map.groupBy(groups, (row) => row.version),
        ([version, rows]) => ({
          version,
          platforms: PLATFORM_ORDER.filter((platform) =>
            rows.some((row) => row.platform === platform),
          ),
          buildsCount: sumBy(rows, (row) => row.builds),
          updatesCount: sumBy(rows, (row) => row.updates),
          latestActivity: rows.reduce((latest, row) => newerOf(latest, row.latest), ""),
        }),
      ).toSorted(
        (left, right) =>
          right.latestActivity.localeCompare(left.latestActivity) ||
          right.version.localeCompare(left.version),
      );

      return {
        items: items.slice(params.offset, params.offset + params.limit),
        total: items.length,
      };
    }),
});
