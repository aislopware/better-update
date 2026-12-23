-- Indexes that match how lookups are made. Additive for clients: no column or
-- row changes, and every dropped index is covered by another one.

-- The orphan check filters on "asset_hash", and SQLite also looks for referring
-- rows by it on every delete from "assets". Without an index each of those
-- scans the whole table. "update_id" lookups use the primary key
-- ("update_id", "asset_key"), so their own index only added write cost.
CREATE INDEX "idx_update_assets_asset" ON "update_assets" ("asset_hash");
DROP INDEX "idx_update_assets_update";

-- An index on "environment" alone made an export read that environment's
-- variables of every organization. The new prefix still serves lookups by
-- organization only.
CREATE INDEX "idx_env_vars_org_env" ON "env_vars" ("organization_id", "environment");
DROP INDEX "idx_env_vars_env";
DROP INDEX "idx_env_vars_org";

-- The variable list looks up one description per row. The unique indexes on this
-- table are partial on "project_id", so that lookup could only narrow to the
-- organization.
CREATE INDEX "idx_env_var_desc_org_key"
  ON "env_var_descriptions" ("organization_id", "key", "project_id");
DROP INDEX "idx_env_var_desc_org";
