import { Context, Effect, Layer } from "effect";

import type { Expression, SqlBool, Selectable } from "kysely";

import { d1Batch, kyselyDb } from "../cloudflare/db";
import { NotFound } from "../errors";
import { onMissingParent } from "./d1-helpers";

import type { Submissions } from "../db/schema";
import type { Platform } from "../models";
import type { SubmissionArchiveSource, SubmissionModel } from "../submission-models";

// -- Port -------------------------------------------------------------------

export interface SubmissionInsert {
  readonly id: string;
  readonly organizationId: string;
  readonly projectId: string;
  readonly platform: Platform;
  readonly profileName: string;
  readonly archiveSource: SubmissionArchiveSource;
  readonly buildId: string | null;
  readonly archiveUrl: string | null;
  readonly submissionConfigJson: string;
  readonly metadataComplete: boolean;
  readonly buildVersion: string | null;
  readonly initiatingUserId: string | null;
  readonly createdAt: string;
}

export interface SubmissionsRepository {
  /**
   * Store a submission and return its id. One of a CFBundleVersion that is
   * already recorded refreshes the newest row instead, so a re-run of the same
   * build adds no duplicate; both happen in one batch, so neither do two runs at
   * once. NotFound when the project or build is gone.
   */
  readonly save: (params: SubmissionInsert) => Effect.Effect<string, NotFound>;

  readonly listByProject: (params: {
    readonly projectId: string;
    readonly platform?: Platform | undefined;
    readonly profile?: string | undefined;
    readonly buildId?: string | undefined;
    readonly limit: number;
    readonly offset: number;
  }) => Effect.Effect<{ readonly items: readonly SubmissionModel[]; readonly total: number }>;

  readonly findById: (params: { readonly id: string }) => Effect.Effect<SubmissionModel, NotFound>;

  readonly delete: (params: { readonly id: string }) => Effect.Effect<void>;

  /**
   * The newest store build (`app-store` / `play-store`) of a project, platform
   * and profile that has an app version and at least one submission, or null.
   */
  readonly findLatestSubmittedStoreBuild: (params: {
    readonly projectId: string;
    readonly platform: Platform;
    readonly profile: string;
  }) => Effect.Effect<{
    readonly appVersion: string;
    readonly buildNumber: string | null;
    readonly runtimeVersion: string | null;
  } | null>;
}

export class SubmissionsRepo extends Context.Service<SubmissionsRepo, SubmissionsRepository>()(
  "api/SubmissionsRepo",
) {}

// -- D1 Adapter -------------------------------------------------------------

const toModel = (row: Selectable<Submissions>): SubmissionModel => ({
  id: row.id,
  organizationId: row.organization_id,
  projectId: row.project_id,
  platform: row.platform,
  profileName: row.profile_name,
  archiveSource: row.archive_source,
  buildId: row.build_id,
  archiveUrl: row.archive_url,
  submissionConfigJson: row.submission_config,
  metadataComplete: row.metadata_complete !== 0,
  buildVersion: row.build_version,
  initiatingUserId: row.initiating_user_id,
  createdAt: row.created_at,
});

export const SubmissionsRepoLive = Layer.succeed(SubmissionsRepo, {
  save: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const { platform, projectId, buildVersion } = params;
      const content = {
        profile_name: params.profileName,
        archive_source: params.archiveSource,
        build_id: params.buildId,
        archive_url: params.archiveUrl,
        submission_config: params.submissionConfigJson,
        metadata_complete: params.metadataComplete ? 1 : 0,
        initiating_user_id: params.initiatingUserId,
        created_at: params.createdAt,
      };
      // Matches nothing for a submission without a version: it names no build.
      const sameBuild = db
        .selectFrom("submissions")
        .select("id")
        .where("project_id", "=", projectId)
        .where("platform", "=", platform)
        .where("build_version", "=", buildVersion === "" ? null : buildVersion)
        .orderBy("created_at", "desc")
        .limit(1);
      const [refreshed] = yield* d1Batch([
        db.updateTable("submissions").set(content).where("id", "=", sameBuild).returning("id"),
        db
          .insertInto("submissions")
          .columns([
            "id",
            "organization_id",
            "project_id",
            "platform",
            "profile_name",
            "archive_source",
            "build_id",
            "archive_url",
            "submission_config",
            "metadata_complete",
            "build_version",
            "initiating_user_id",
            "created_at",
          ])
          .expression(
            db
              .selectNoFrom((eb) => [
                eb.val(params.id).as("id"),
                eb.val(params.organizationId).as("organization_id"),
                eb.val(projectId).as("project_id"),
                eb.val(platform).as("platform"),
                eb.val(content.profile_name).as("profile_name"),
                eb.val(content.archive_source).as("archive_source"),
                eb.val(content.build_id).as("build_id"),
                eb.val(content.archive_url).as("archive_url"),
                eb.val(content.submission_config).as("submission_config"),
                eb.val(content.metadata_complete).as("metadata_complete"),
                eb.val(buildVersion).as("build_version"),
                eb.val(content.initiating_user_id).as("initiating_user_id"),
                eb.val(content.created_at).as("created_at"),
              ])
              .where((eb) => eb.not(eb.exists(sameBuild))),
          ),
      ]).pipe(onMissingParent(new NotFound({ message: "The project or build no longer exists" })));
      return refreshed[0]?.id ?? params.id;
    }),

  listByProject: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const { platform, profile, buildId } = params;
      // Shared by the count and page queries so `total` respects the filters.
      const filtered = db
        .selectFrom("submissions")
        .where("project_id", "=", params.projectId)
        .where((eb) => {
          const conditions: (Expression<SqlBool> | null)[] = [
            platform === undefined ? null : eb("platform", "=", platform),
            profile === undefined ? null : eb("profile_name", "=", profile),
            buildId === undefined ? null : eb("build_id", "=", buildId),
          ];
          return eb.and(conditions.filter((cond): cond is Expression<SqlBool> => cond !== null));
        });
      const [[countRow], rows] = yield* d1Batch([
        filtered.select((eb) => eb.fn.countAll<number>().as("count")),
        filtered
          .selectAll()
          .orderBy("created_at", "desc")
          .limit(params.limit)
          .offset(params.offset),
      ]);
      return { items: rows.map(toModel), total: countRow?.count ?? 0 };
    }),

  findById: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const row = yield* Effect.promise(async () =>
        db.selectFrom("submissions").selectAll().where("id", "=", params.id).executeTakeFirst(),
      );
      if (row === undefined) {
        return yield* new NotFound({ message: "Submission not found" });
      }
      return toModel(row);
    }),

  delete: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      yield* Effect.promise(async () =>
        db.deleteFrom("submissions").where("id", "=", params.id).execute(),
      );
    }),

  findLatestSubmittedStoreBuild: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("builds as b")
          .select((eb) => [
            eb.ref("b.app_version").$castTo<string>().as("app_version"),
            "b.build_number",
            "b.runtime_version",
          ])
          .where("b.project_id", "=", params.projectId)
          .where("b.platform", "=", params.platform)
          .where("b.profile", "=", params.profile)
          .where("b.distribution", "=", params.platform === "ios" ? "app-store" : "play-store")
          .where("b.app_version", "is not", null)
          .where((eb) =>
            eb.exists(
              eb
                .selectFrom("submissions as s")
                .select("s.id")
                .whereRef("s.build_id", "=", "b.id")
                // Older rows can name a build of another project.
                .whereRef("s.project_id", "=", "b.project_id"),
            ),
          )
          .orderBy("b.created_at", "desc")
          .orderBy("b.id", "desc")
          .limit(1)
          .executeTakeFirst(),
      );
      return row === undefined
        ? null
        : {
            appVersion: row.app_version,
            buildNumber: row.build_number,
            runtimeVersion: row.runtime_version,
          };
    }),
});
