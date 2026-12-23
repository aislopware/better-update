import { toDbNull } from "@better-update/type-guards";
import { Context, Effect, Layer } from "effect";
import { chunk } from "es-toolkit";
import { expressionBuilder } from "kysely";

import { D1_IN_PARAM_CHUNK, d1Batch, kyselyDb } from "../cloudflare/db";
import { NotFound } from "../errors";
import { auditDeleteQuery } from "./audit-logs";
import {
  buildObjectKeys,
  selectBuildsWithArtifact,
  toBuildWithArtifact,
  undoDeletedBuild,
} from "./build-row";
import { containsText, onMissingParent } from "./d1-helpers";

import type { DB } from "../db/schema";
import type { ArtifactFormat, BuildWithArtifactModel, Distribution } from "../models";
import type { AuditLogEntry } from "./audit-logs";

type BuildPlatform = BuildWithArtifactModel["platform"];

export type BuildSortKey =
  | "createdAt"
  | "platform"
  | "distribution"
  | "runtimeVersion"
  | "appVersion";

export type BuildSortOrder = "asc" | "desc";

// -- Port ------------------------------------------------------------------

interface BuildListFilters {
  readonly projectId: string;
  readonly platforms?: readonly BuildPlatform[];
  readonly profile?: string;
  readonly runtimeVersion?: string;
  readonly fingerprintHash?: string;
  /** User-facing distribution filter (multi-value). */
  readonly distribution?: readonly Distribution[];
  /** Audience-resolved distribution set — AND'd with `distribution`. */
  readonly distributions?: readonly Distribution[];
  readonly query?: string;
}

export interface BuildRepository {
  /**
   * Store a build and its artifact, or do nothing when the id is already
   * stored. Returns the stored build either way; NotFound when its project is
   * gone, or when the build was stored before and deleted since.
   */
  readonly insert: (params: {
    readonly id: string;
    readonly projectId: string;
    readonly platform: BuildPlatform;
    readonly profile: string;
    readonly distribution: Distribution;
    readonly runtimeVersion: string | null;
    readonly appVersion: string | null;
    readonly buildNumber: string | null;
    readonly bundleId: string | null;
    readonly gitRef: string | null;
    readonly gitCommit: string | null;
    readonly gitDirty: boolean;
    readonly message: string | null;
    readonly metadataJson: string;
    readonly fingerprintHash: string | null;
    readonly artifact: {
      readonly r2Key: string;
      readonly format: ArtifactFormat;
      readonly contentType: string;
      readonly byteSize: number;
      readonly sha256: string;
    };
  }) => Effect.Effect<BuildWithArtifactModel, NotFound>;

  /** The newest `limit` builds of a fingerprint. */
  readonly listByProjectAndFingerprint: (params: {
    readonly projectId: string;
    readonly fingerprintHash: string;
    readonly limit: number;
  }) => Effect.Effect<readonly BuildWithArtifactModel[]>;

  readonly findById: (params: {
    readonly id: string;
  }) => Effect.Effect<BuildWithArtifactModel, NotFound>;

  readonly findArtifactR2KeyById: (params: { readonly id: string }) => Effect.Effect<string | null>;

  readonly findArtifactAccessInfoByIdAndOrg: (params: {
    readonly id: string;
    readonly organizationId: string;
  }) => Effect.Effect<{ readonly projectId: string; readonly r2Key: string } | null>;

  readonly findInstallInfoById: (params: { readonly id: string }) => Effect.Effect<{
    readonly distribution: Distribution;
    readonly bundleId: string | null;
    readonly appVersion: string | null;
    readonly message: string | null;
    readonly r2Key: string;
  } | null>;

  /**
   * Builds past the retention cutoff that still hold an artifact and are in no
   * desktop update feed.
   */
  readonly findExpiredArtifactBatch: (params: {
    readonly profile: string;
    readonly cutoff: string;
    readonly limit: number;
  }) => Effect.Effect<readonly string[]>;

  /**
   * Drop the artifact, install artifact and Sparkle delta rows of GC'd builds
   * (the build row stays) and return the keys of their objects, which are then
   * the caller's to delete. A build released since it was found is left alone,
   * and one that is claimed can no longer be released.
   */
  readonly claimArtifacts: (params: {
    readonly buildIds: readonly string[];
  }) => Effect.Effect<readonly string[]>;

  /**
   * Builds able to install an update currently served by a channel: their
   * `(platform, runtime_version)` matches a servable update (rollout > 0) on
   * one of the channel's reachable branches. Newest first, with an exact total.
   */
  readonly listCompatibleWithBranches: (params: {
    readonly projectId: string;
    readonly branchIds: readonly string[];
    readonly limit: number;
    readonly offset: number;
  }) => Effect.Effect<{
    readonly items: readonly BuildWithArtifactModel[];
    readonly total: number;
  }>;

  readonly list: (
    params: BuildListFilters & {
      readonly sort: BuildSortKey;
      readonly order: BuildSortOrder;
      readonly limit: number;
      readonly offset: number;
    },
  ) => Effect.Effect<{
    readonly items: readonly BuildWithArtifactModel[];
    readonly total: number;
  }>;

  /**
   * The builds-bucket keys of a build's artifact, install artifact and Sparkle
   * deltas. Its rows are the only record of them and go with the build.
   */
  readonly findOwnedR2Keys: (params: { readonly id: string }) => Effect.Effect<readonly string[]>;

  /** Delete a build and store `audit`, which also keeps `insert` from storing it again. */
  readonly deleteById: (params: {
    readonly id: string;
    readonly audit: AuditLogEntry;
  }) => Effect.Effect<void, NotFound>;
}

export class BuildRepo extends Context.Service<BuildRepo, BuildRepository>()("api/BuildRepo") {}

// -- D1 Adapter ------------------------------------------------------------

// Sort whitelist → `builds` column reference. The trailing `b.id` tie-break that
// keeps pagination stable is applied at the call site.
const buildSortColumn = {
  createdAt: "b.created_at",
  platform: "b.platform",
  distribution: "b.distribution",
  runtimeVersion: "b.runtime_version",
  appVersion: "b.app_version",
} as const satisfies Record<BuildSortKey, string>;

type BuildAlias = Record<"b", DB["builds"]>;

// The two list filters below each serve a count and a page query, so `total`
// always agrees with the rows.

const buildListFilter = (params: BuildListFilters) => {
  const eb = expressionBuilder<BuildAlias, "b">();
  return eb.and([
    eb("b.project_id", "=", params.projectId),
    ...(params.platforms?.length ? [eb("b.platform", "in", params.platforms)] : []),
    ...(params.profile ? [eb("b.profile", "=", params.profile)] : []),
    ...(params.runtimeVersion ? [eb("b.runtime_version", "=", params.runtimeVersion)] : []),
    ...(params.fingerprintHash ? [eb("b.fingerprint_hash", "=", params.fingerprintHash)] : []),
    ...(params.distribution?.length ? [eb("b.distribution", "in", params.distribution)] : []),
    ...(params.distributions?.length ? [eb("b.distribution", "in", params.distributions)] : []),
    ...(params.query
      ? [
          eb.or([
            containsText(eb.ref("b.message"), params.query),
            containsText(eb.ref("b.git_commit"), params.query),
            containsText(eb.ref("b.git_ref"), params.query),
          ]),
        ]
      : []),
  ]);
};

/**
 * Builds with a servable update on one of `branchIds`: same platform and
 * runtime version, published (an embedded baseline is only a patch-base
 * registration) and past 0%. The compatibility matrix stops at the newest fully
 * rolled-out update, itself servable, so it reports a group exactly when any of
 * its rows passes this test.
 */
const compatibleBuildFilter = (projectId: string, branchIds: readonly string[]) => {
  const eb = expressionBuilder<DB & BuildAlias, "b">();
  return eb.and([
    eb("b.project_id", "=", projectId),
    eb.exists(
      eb
        .selectFrom("updates as u")
        .select("u.id")
        .where("u.branch_id", "in", branchIds)
        .whereRef("u.platform", "=", "b.platform")
        .whereRef("u.runtime_version", "=", "b.runtime_version")
        .where("u.is_embedded", "=", (row) => row.lit(0))
        .where("u.rollout_percentage", ">", 0),
    ),
  ]);
};

export const BuildRepoLive = Layer.succeed(BuildRepo, {
  insert: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const now = new Date().toISOString();

      const { 3: found } = yield* d1Batch([
        db
          .insertInto("builds")
          .values({
            id: params.id,
            project_id: params.projectId,
            platform: params.platform,
            profile: params.profile,
            distribution: params.distribution,
            runtime_version: params.runtimeVersion,
            app_version: params.appVersion,
            build_number: params.buildNumber,
            bundle_id: params.bundleId,
            git_ref: params.gitRef,
            git_commit: params.gitCommit,
            git_dirty: params.gitDirty ? 1 : 0,
            message: params.message,
            metadata_json: params.metadataJson,
            fingerprint_hash: params.fingerprintHash,
            created_at: now,
          })
          .onConflict((oc) => oc.column("id").doNothing()),
        db
          .insertInto("build_artifacts")
          .values({
            build_id: params.id,
            r2_key: params.artifact.r2Key,
            format: params.artifact.format,
            content_type: params.artifact.contentType,
            byte_size: params.artifact.byteSize,
            sha256: params.artifact.sha256,
            created_at: now,
          })
          .onConflict((oc) => oc.column("build_id").doNothing()),
        // A repeated completion can have read its reservation before the build was
        // deleted, and its file went with it.
        undoDeletedBuild(db, params),
        selectBuildsWithArtifact(db).where("b.id", "=", params.id),
      ]).pipe(onMissingParent(new NotFound({ message: "Project not found" })));

      const [stored] = found;
      if (stored === undefined) {
        return yield* new NotFound({ message: "Build not found" });
      }
      return toBuildWithArtifact(stored);
    }),

  findById: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;

      const row = yield* Effect.promise(async () =>
        selectBuildsWithArtifact(db).where("b.id", "=", params.id).executeTakeFirst(),
      );

      if (!row) {
        return yield* new NotFound({ message: "Build not found" });
      }

      return toBuildWithArtifact(row);
    }),

  findArtifactR2KeyById: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("build_artifacts")
          .select("r2_key")
          .where("build_id", "=", params.id)
          .executeTakeFirst(),
      );
      return toDbNull(row?.r2_key);
    }),

  findArtifactAccessInfoByIdAndOrg: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("build_artifacts as a")
          .innerJoin("builds as b", "b.id", "a.build_id")
          .innerJoin("projects as p", "p.id", "b.project_id")
          .select(["a.r2_key", "b.project_id"])
          .where("a.build_id", "=", params.id)
          .where("p.organization_id", "=", params.organizationId)
          .executeTakeFirst(),
      );
      return row ? { projectId: row.project_id, r2Key: row.r2_key } : null;
    }),

  findInstallInfoById: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const row = yield* Effect.promise(async () =>
        db
          .selectFrom("builds as b")
          .innerJoin("build_artifacts as a", "a.build_id", "b.id")
          .select((eb) => [
            eb.ref("b.distribution").$castTo<Distribution>().as("distribution"),
            "b.bundle_id",
            "b.app_version",
            "b.message",
            "a.r2_key",
          ])
          .where("b.id", "=", params.id)
          .executeTakeFirst(),
      );

      return row
        ? {
            distribution: row.distribution,
            bundleId: row.bundle_id,
            appVersion: row.app_version,
            message: row.message,
            r2Key: row.r2_key,
          }
        : null;
    }),

  findExpiredArtifactBatch: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const rows = yield* Effect.promise(async () =>
        db
          .selectFrom("builds as b")
          .innerJoin("build_artifacts as a", "a.build_id", "b.id")
          .leftJoin("desktop_releases as r", "r.build_id", "b.id")
          .select((eb) => eb.ref("b.id").$castTo<string>().as("id"))
          .where("b.profile", "=", params.profile)
          .where("b.created_at", "<", params.cutoff)
          .where("r.id", "is", null)
          .limit(params.limit)
          .execute(),
      );

      return rows.map((row) => row.id);
    }),

  claimArtifacts: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const released = db.selectFrom("desktop_releases").select("build_id");
      const claimed = yield* Effect.forEach(chunk(params.buildIds, D1_IN_PARAM_CHUNK), (ids) =>
        d1Batch([
          db
            .deleteFrom("build_artifacts")
            .where("build_id", "in", ids)
            .where("build_id", "not in", released)
            .returning(["r2_key", "format"]),
          db
            .deleteFrom("build_install_artifacts")
            .where("build_id", "in", ids)
            .where("build_id", "not in", released)
            .returning("r2_key"),
          db
            .deleteFrom("desktop_build_deltas")
            .where("build_id", "in", ids)
            .where("build_id", "not in", released)
            .returning("r2_key"),
        ]),
      );
      return claimed.flatMap(([artifacts, installs, deltas]) =>
        buildObjectKeys(artifacts, [...installs, ...deltas]),
      );
    }),

  listCompatibleWithBranches: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      // A branch-less channel cannot serve updates; also keeps Kysely from
      // emitting an invalid empty `IN ()`.
      if (params.branchIds.length === 0) {
        return { items: [], total: 0 };
      }
      const filter = compatibleBuildFilter(params.projectId, params.branchIds);

      const [[countRow], rows] = yield* d1Batch([
        db
          .selectFrom("builds as b")
          .where(filter)
          .select((eb) => eb.fn.countAll<number>().as("count")),
        selectBuildsWithArtifact(db)
          .where(filter)
          .orderBy("b.created_at", "desc")
          .orderBy("b.id", "desc")
          .limit(params.limit)
          .offset(params.offset),
      ]);

      return { items: rows.map(toBuildWithArtifact), total: countRow?.count ?? 0 };
    }),

  list: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const filter = buildListFilter(params);

      const [[countRow], rows] = yield* d1Batch([
        db
          .selectFrom("builds as b")
          .where(filter)
          .select((eb) => eb.fn.countAll<number>().as("count")),
        selectBuildsWithArtifact(db)
          .where(filter)
          .orderBy(buildSortColumn[params.sort], params.order)
          .orderBy("b.id", params.order)
          .limit(params.limit)
          .offset(params.offset),
      ]);

      return { items: rows.map(toBuildWithArtifact), total: countRow?.count ?? 0 };
    }),

  listByProjectAndFingerprint: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const rows = yield* Effect.promise(async () =>
        selectBuildsWithArtifact(db)
          .where("b.project_id", "=", params.projectId)
          .where("b.fingerprint_hash", "=", params.fingerprintHash)
          .orderBy("b.created_at", "desc")
          .orderBy("b.id", "desc")
          .limit(params.limit)
          .execute(),
      );
      return rows.map(toBuildWithArtifact);
    }),

  findOwnedR2Keys: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const [artifacts, installs, deltas] = yield* d1Batch([
        db
          .selectFrom("build_artifacts")
          .select(["r2_key", "format"])
          .where("build_id", "=", params.id),
        db.selectFrom("build_install_artifacts").select("r2_key").where("build_id", "=", params.id),
        db.selectFrom("desktop_build_deltas").select("r2_key").where("build_id", "=", params.id),
      ]);
      return buildObjectKeys(artifacts, [...installs, ...deltas]);
    }),

  deleteById: (params) =>
    Effect.gen(function* () {
      const db = yield* kyselyDb;
      const { 1: deleted } = yield* d1Batch([
        auditDeleteQuery(
          db,
          params.audit,
          db.selectFrom("builds").select("id").where("id", "=", params.id),
        ),
        db.deleteFrom("builds").where("id", "=", params.id).returning("id"),
      ]);

      if (deleted.length === 0) {
        return yield* new NotFound({ message: "Build not found" });
      }
    }),
});
