-- Indexes for queries that read far more rows than they return. No column or
-- row changes.

-- Every electron-updater check asks for its channel's critical releases. There
-- are few, so a search through the feed index read the channel's whole history.
CREATE INDEX "idx_desktop_releases_critical"
  ON "desktop_releases" ("project_id", "channel", "created_at" DESC, "id" DESC)
  WHERE "critical" = 1;

-- The branch and project lists count published updates only, and no index told
-- those from embedded baselines, so every count read the update rows. "id" is
-- part of it for the update list: without it, SQLite picked this index and then
-- sorted the whole branch.
CREATE INDEX "idx_updates_branch_published"
  ON "updates" ("branch_id", "created_at" DESC, "id" DESC)
  WHERE "is_embedded" = 0;

-- Without the order, SQLite preferred the index that has it ("project_id",
-- "created_at", "id") and searched all builds of the project for one fingerprint.
DROP INDEX "idx_builds_fingerprint";
CREATE INDEX "idx_builds_fingerprint"
  ON "builds" ("project_id", "fingerprint_hash", "created_at" DESC, "id" DESC)
  WHERE "fingerprint_hash" IS NOT NULL;

-- An electron-updater client asks for the blockmap of the version it runs, which
-- is found by that version.
CREATE INDEX "idx_builds_app_version" ON "builds" ("project_id", "app_version");
